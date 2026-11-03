import type { StockItem } from "./types";
import type { KnownStructure } from "./preferences";
import { getPlanningDatabase, stockMetadataStoreName, stockStoreName } from "./planningDatabase";

const stockSnapshotKey = "last-refresh";

export type StockLocation = {
  systemId: number;
  systemName: string;
  structureId: string | null;
  structureName: string;
};

export type StockRecord = StockLocation & {
  source?: "esi" | "marketOrder";
  items: StockItem[];
};

function locationKey(location: StockLocation) {
  return `${location.systemId}:${location.structureId ?? "system"}`;
}

/**
 * Identifies saved structures so Assets cannot remove their shared production configuration.
 * @param location A nominated station, system, or structure stock location.
 * @param structures Known local and ESI-linked structures.
 * @returns Whether the stock location represents a known structure rather than a removable nomination.
 */
export function isKnownStructureLocation(
  location: StockLocation,
  structures: readonly KnownStructure[],
): boolean {
  return structures.some(
    (structure) =>
      structure.id === location.structureId
      || (
        structure.esiStructureId !== undefined
        && String(structure.esiStructureId) === location.structureId
      )
      || (
        structure.esiStructureId === undefined
        && structure.plannerLocationId !== undefined
        && String(structure.plannerLocationId) === location.structureId
      ),
  );
}

/**
 * Resolves a stock location's numeric identity without treating local structures as system stock.
 * @param location Station, structure, or system stock location.
 * @param structures Known structures with stable local planner IDs or real ESI IDs.
 * @returns The location ID used by planner inclusion preferences.
 */
export function stockLocationId(
  location: StockLocation,
  structures: readonly KnownStructure[],
): number {
  if (location.structureId !== null) {
    const numericId = Number(location.structureId);
    if (Number.isSafeInteger(numericId) && numericId !== 0) return numericId;
    const structure = structures.find((entry) => entry.id === location.structureId);
    return structure?.esiStructureId ?? structure?.plannerLocationId ?? location.systemId;
  }
  return location.systemId;
}

/**
 * Joins saved stock with known structures, retaining empty locations for manual inventory entry.
 * @param records Saved manual or authorized ESI stock records.
 * @param structures Structures nominated in the local structure store.
 * @returns Stock records with current structure names and empty rows for missing locations.
 */
export function mergeKnownStockLocations(
  records: readonly StockRecord[],
  structures: readonly KnownStructure[],
): StockRecord[] {
  const structureById = new Map<string, KnownStructure>();
  for (const structure of structures) {
    structureById.set(structure.id, structure);
    if (structure.esiStructureId !== undefined) {
      structureById.set(String(structure.esiStructureId), structure);
    }
  }
  const locations = records.map((record) => {
    const structure =
      record.structureId === null ? undefined : structureById.get(record.structureId);
    if (!structure) return record;
    return {
      ...record,
      systemId: structure.systemId,
      systemName: structure.systemName,
      structureName: structure.name,
    };
  });
  const representedIds = new Set(locations.map((record) => record.structureId));
  for (const structure of structures) {
    const structureId = String(structure.esiStructureId ?? structure.id);
    if (representedIds.has(structure.id) || representedIds.has(structureId)) continue;
    locations.push({
      systemId: structure.systemId,
      systemName: structure.systemName,
      structureId,
      structureName: structure.name,
      items: [],
    });
    representedIds.add(structureId);
  }
  return locations;
}

function isStockRecord(value: unknown): value is StockRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    Number.isInteger(record.systemId)
    && typeof record.systemName === "string"
    && Array.isArray(record.items)
  );
}

export async function loadStock(location: StockLocation) {
  const database = await getPlanningDatabase();
  return new Promise<StockRecord | null>((resolve, reject) => {
    const request = database
      .transaction(stockStoreName, "readonly")
      .objectStore(stockStoreName)
      .get(locationKey(location));
    request.onsuccess = () => {
      const value: unknown = request.result;
      resolve(isStockRecord(value) ? value : null);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Could not load stock."));
    };
  });
}

export async function loadStockRecords() {
  const database = await getPlanningDatabase();
  return new Promise<StockRecord[]>((resolve, reject) => {
    const request = database
      .transaction(stockStoreName, "readonly")
      .objectStore(stockStoreName)
      .getAll();
    request.onsuccess = () => {
      resolve(request.result.filter(isStockRecord));
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Could not load stock locations."));
    };
  });
}

export async function saveStock(record: StockRecord) {
  const database = await getPlanningDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(stockStoreName, "readwrite");
    transaction.objectStore(stockStoreName).put(record, locationKey(record));
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("Could not save stock."));
    };
  });
}

export async function replaceEsiStock(records: StockRecord[]) {
  const database = await getPlanningDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(stockStoreName, "readwrite");
    const store = transaction.objectStore(stockStoreName);
    const request = store.getAll();
    request.onsuccess = () => {
      for (const record of request.result.filter(isStockRecord)) {
        if (record.source === "esi") store.delete(locationKey(record));
      }
      for (const record of records) store.put({ ...record, source: "esi" }, locationKey(record));
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Could not replace cached ESI stock."));
    };
    transaction.oncomplete = () => {
      void saveStockSnapshotTime();
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("Could not replace cached ESI stock."));
    };
  });
}

export async function loadStockSnapshotTime() {
  const database = await getPlanningDatabase();
  return new Promise<number | null>((resolve, reject) => {
    const request = database
      .transaction(stockMetadataStoreName, "readonly")
      .objectStore(stockMetadataStoreName)
      .get(stockSnapshotKey);
    request.onsuccess = () => {
      resolve(typeof request.result === "number" ? request.result : null);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Could not load stock metadata."));
    };
  });
}

async function saveStockSnapshotTime() {
  const database = await getPlanningDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(stockMetadataStoreName, "readwrite");
    transaction.objectStore(stockMetadataStoreName).put(Date.now(), stockSnapshotKey);
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("Could not save stock metadata."));
    };
  });
}

export async function deleteStock(location: StockLocation) {
  const database = await getPlanningDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(stockStoreName, "readwrite");
    transaction.objectStore(stockStoreName).delete(locationKey(location));
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("Could not remove stock."));
    };
  });
}

/**
 * Deletes only manual stock, preserving ESI or market-order cache at the same key atomically.
 * @param location The nominated location whose manual inventory should be cleared.
 * @returns Completion of the guarded browser-storage transaction.
 */
export async function deleteManualStock(location: StockLocation): Promise<void> {
  return mutateManualStock(location, "remove");
}

/**
 * Clears manual items while retaining the nominated location and preserving hidden ESI cache.
 * @param location The location whose manual item list should be emptied.
 * @returns Completion of the guarded browser-storage transaction.
 */
export async function clearManualStock(location: StockLocation): Promise<void> {
  return mutateManualStock(location, "clear");
}

/**
 * Applies a manual-only inventory mutation atomically, without touching ESI or market-order stock.
 * @param location The affected stock location.
 * @param operation Whether to keep an empty nomination or remove its manual stock record.
 * @returns Completion of the guarded browser-storage transaction.
 */
async function mutateManualStock(
  location: StockLocation,
  operation: "clear" | "remove",
): Promise<void> {
  const database = await getPlanningDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(stockStoreName, "readwrite");
    const store = transaction.objectStore(stockStoreName);
    const key = locationKey(location);
    const request = store.get(key);
    request.onsuccess = () => {
      const record: unknown = request.result;
      if (record !== undefined && (!isStockRecord(record) || record.source !== undefined)) return;
      if (operation === "clear") store.put({ ...location, items: [] }, key);
      else store.delete(key);
    };
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("Could not clear manual stock."));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error("Could not clear manual stock."));
    };
  });
}

export { locationKey };
