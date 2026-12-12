import type { KnownStructure } from "./preferences";
import {
  buildStoreName,
  getPlanningDatabase,
  plannerPreferencesStoreName,
  stockStoreName,
  structureStoreName,
} from "./planningDatabase";
import type {
  DiscoveredStructureIdentity,
  StructureIdentityReconciliation,
} from "./structureReconciliation";
import {
  migrateExcludedLocationIds,
  migratePlannerLocationIds,
  reconcileStructureIdentities,
} from "./structureReconciliation";

const structureKey = "known";
const localStorageKey = "assembly-line-known-structures";
const stockpilesKey = "current-stockpiles";
const legacyStockpilesKey = "current-buckets";
const plannerLocationsKey = "locations";
const excludedLocationIdsKey = "excluded-location-ids";
const structureLocationAliasesKey = "structure-location-aliases";

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Validates saved structures; zero rig IDs denote unfilled rig slots. */
function isKnownStructure(value: unknown): value is KnownStructure {
  if (!value || typeof value !== "object") return false;
  const structure = value as Record<string, unknown>;
  return (
    typeof structure.id === "string"
    && (
      structure.plannerLocationId === undefined
      || (
        Number.isSafeInteger(structure.plannerLocationId)
        && Number(structure.plannerLocationId) < 0
      )
    )
    && Number.isInteger(structure.systemId)
    && typeof structure.systemName === "string"
    && typeof structure.type === "string"
    && Number.isSafeInteger(structure.typeId)
    && Number(structure.typeId) > 0
    && typeof structure.size === "string"
    && typeof structure.name === "string"
    && Array.isArray(structure.rigTypeIds)
    && structure.rigTypeIds.every((typeId) => Number.isSafeInteger(typeId) && typeId >= 0)
  );
}

/** Assigns stable negative planner IDs to local structures without an ESI structure ID. */
export function assignPlannerLocationIds(structures: KnownStructure[]): KnownStructure[] {
  const usedIds = new Set<number>();
  const nextStructures = structures.map((structure) => ({ ...structure }));

  for (const structure of nextStructures) {
    const locationId = structure.plannerLocationId;
    if (
      structure.esiStructureId === undefined
      && locationId !== undefined
      && Number.isSafeInteger(locationId)
      && locationId < 0
      && !usedIds.has(locationId)
    ) {
      usedIds.add(locationId);
    }
    else {
      delete structure.plannerLocationId;
    }
  }

  let nextId = -1;
  for (const structure of nextStructures) {
    if (structure.esiStructureId !== undefined || structure.plannerLocationId !== undefined) {
      continue;
    }
    while (usedIds.has(nextId)) nextId -= 1;
    structure.plannerLocationId = nextId;
    usedIds.add(nextId);
    nextId -= 1;
  }

  return nextStructures;
}

function loadLocalStructures() {
  if (typeof window === "undefined") return [];
  try {
    const stored = window.localStorage.getItem(localStorageKey);
    const parsed: unknown = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.filter(isKnownStructure) : [];
  }
  catch {
    return [];
  }
}

function saveLocalStructures(structures: KnownStructure[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(localStorageKey, JSON.stringify(structures));
}

export async function loadStructures() {
  try {
    const database = await getPlanningDatabase();
    const structures = await new Promise<KnownStructure[]>((resolve, reject) => {
      const request = database
        .transaction(structureStoreName, "readonly")
        .objectStore(structureStoreName)
        .get(structureKey);
      request.onsuccess = () => {
        resolve(Array.isArray(request.result) ? request.result.filter(isKnownStructure) : []);
      };
      request.onerror = () => {
        reject(request.error ?? new Error("Could not load known structures."));
      };
    });
    if (structures.length > 0) {
      const normalizedStructures = assignPlannerLocationIds(structures);
      saveLocalStructures(normalizedStructures);
      if (JSON.stringify(normalizedStructures) !== JSON.stringify(structures)) {
        void saveStructures(normalizedStructures);
      }
      return normalizedStructures;
    }
  }
  catch {}
  const storedStructures = loadLocalStructures();
  const structures = assignPlannerLocationIds(storedStructures);
  if (JSON.stringify(structures) !== JSON.stringify(storedStructures)) {
    void saveStructures(structures);
  }
  return structures;
}

function replaceRawStockpileLocationIds(
  value: unknown,
  locationIdMap: ReadonlyMap<number, number>,
): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const stockpile = value as Record<string, unknown>;
  if (!stockpile.locations || typeof stockpile.locations !== "object") return value;
  const locations = Object.fromEntries(
    Object
      .entries(stockpile.locations)
      .map(([key, locationId]) => [
        key,
        typeof locationId === "number" ? (locationIdMap.get(locationId) ?? locationId) : locationId,
      ]),
  );
  const assignments =
    stockpile.groupAssignments && typeof stockpile.groupAssignments === "object"
      ? Object.fromEntries(
          Object
            .entries(stockpile.groupAssignments)
            .map(([key, locationId]) => [
              key,
              typeof locationId === "number"
                ? (locationIdMap.get(locationId) ?? locationId)
                : locationId,
            ]),
        )
      : stockpile.groupAssignments;
  return { ...stockpile, locations, groupAssignments: assignments };
}

/**
 * Upgrades matched local structures and all saved planner references in a single IndexedDB transaction.
 * @param discovered Structures found in the authorized cached asset snapshot.
 * @param knownStructures Current local structures, used if the database has no structure record yet.
 * @returns The persisted structure list after any unambiguous identity upgrades.
 */
export async function reconcileStoredStructureIdentities(
  discovered: readonly DiscoveredStructureIdentity[],
  knownStructures: readonly KnownStructure[],
): Promise<Pick<StructureIdentityReconciliation, "structures" | "locationIdMap">> {
  const database = await getPlanningDatabase();
  return new Promise<Pick<StructureIdentityReconciliation, "structures" | "locationIdMap">>(
    (resolve, reject) => {
      const transaction = database.transaction(
        [structureStoreName, buildStoreName, plannerPreferencesStoreName, stockStoreName],
        "readwrite",
      );
      const structureStore = transaction.objectStore(structureStoreName);
      const buildStore = transaction.objectStore(buildStoreName);
      const preferencesStore = transaction.objectStore(plannerPreferencesStoreName);
      const stockStore = transaction.objectStore(stockStoreName);
      const structureRequest = structureStore.get(structureKey);
      const stockpileRequest = buildStore.get(stockpilesKey);
      const legacyStockpileRequest = buildStore.get(legacyStockpilesKey);
      const locationsRequest = preferencesStore.get(plannerLocationsKey);
      const excludedIdsRequest = preferencesStore.get(excludedLocationIdsKey);
      const aliasesRequest = preferencesStore.get(structureLocationAliasesKey);
      const stockRecordsRequest = stockStore.getAll();
      const stockKeysRequest = stockStore.getAllKeys();
      const requestCount = 8;
      let completedRequests = 0;
      let resultStructures: KnownStructure[] = [...knownStructures];
      let resultLocationIdMap = new Map<number, number>();

      transaction.oncomplete = () => {
        try {
          saveLocalStructures(resultStructures);
          resolve({ structures: resultStructures, locationIdMap: resultLocationIdMap });
        }
        catch (error) {
          reject(asError(error));
        }
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error("Could not reconcile saved structure identities."));
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error("Could not reconcile saved structure identities."));
      };

      function finishReadPhase() {
        completedRequests += 1;
        if (completedRequests !== requestCount) return;
        try {
          const storedStructures = Array.isArray(structureRequest.result)
            ? structureRequest.result.filter(isKnownStructure)
            : [];
          const sourceStructures =
            storedStructures.length > 0 ? storedStructures : [...knownStructures];
          const reconciliation = reconcileStructureIdentities(sourceStructures, discovered);
          resultStructures = reconciliation.structures;
          resultLocationIdMap = reconciliation.locationIdMap;
          if (reconciliation.locationIdMap.size === 0) return;

          structureStore.put(resultStructures, structureKey);
          const aliases: Record<string, number> = {};
          const previousAliases: unknown = aliasesRequest.result;
          if (
            previousAliases
            && typeof previousAliases === "object"
            && !Array.isArray(previousAliases)
          ) {
            for (const [oldId, newId] of Object.entries(previousAliases)) {
              if (/^-\d+$/.test(oldId) && Number.isSafeInteger(newId) && Number(newId) > 0) {
                aliases[oldId] = Number(newId);
              }
            }
          }
          for (const [oldId, newId] of reconciliation.locationIdMap) {
            aliases[String(oldId)] = newId;
          }
          preferencesStore.put(aliases, structureLocationAliasesKey);
          for (const [key, values] of [
            [stockpilesKey, stockpileRequest.result],
            [legacyStockpilesKey, legacyStockpileRequest.result],
          ] as const) {
            if (Array.isArray(values)) {
              buildStore.put(
                values.map((value) =>
                  replaceRawStockpileLocationIds(value, reconciliation.locationIdMap),
                ),
                key,
              );
            }
          }

          const storedLocations: unknown = locationsRequest.result;
          if (
            storedLocations
            && typeof storedLocations === "object"
            && !Array.isArray(storedLocations)
          ) {
            const migratedLocations = migratePlannerLocationIds(
              storedLocations,
              reconciliation.locationIdMap,
              resultStructures,
            );
            preferencesStore.put(migratedLocations, plannerLocationsKey);
          }
          const excludedIds: unknown = excludedIdsRequest.result;
          if (Array.isArray(excludedIds) && excludedIds.every(Number.isSafeInteger)) {
            preferencesStore.put(
              migrateExcludedLocationIds(excludedIds, reconciliation.locationIdMap),
              excludedLocationIdsKey,
            );
          }

          const stockRecords: unknown[] = stockRecordsRequest.result;
          const stockKeys = stockKeysRequest.result;
          const occupiedKeys = new Set(stockKeys.map(String));
          for (let index = 0; index < stockRecords.length; index += 1) {
            const record = stockRecords[index];
            if (!record || typeof record !== "object" || Array.isArray(record)) continue;
            const stockRecord = record as Record<string, unknown>;
            if (typeof stockRecord.structureId !== "string") continue;
            const newStructureId = reconciliation.structureIdMap.get(stockRecord.structureId);
            if (!newStructureId || typeof stockRecord.systemId !== "number") continue;
            const oldKey = stockKeys[index];
            const newKey = `${stockRecord.systemId}:${newStructureId}`;
            if (occupiedKeys.has(newKey)) continue;
            stockStore.put({ ...stockRecord, structureId: newStructureId }, newKey);
            stockStore.delete(oldKey);
            occupiedKeys.add(newKey);
          }
        }
        catch (error) {
          try {
            transaction.abort();
          }
          catch {}
          reject(asError(error));
        }
      }

      for (const request of [
        structureRequest,
        stockpileRequest,
        legacyStockpileRequest,
        locationsRequest,
        excludedIdsRequest,
        aliasesRequest,
        stockRecordsRequest,
        stockKeysRequest,
      ]) {
        request.onsuccess = finishReadPhase;
        request.onerror = () => {
          try {
            transaction.abort();
          }
          catch {}
          reject(request.error ?? new Error("Could not read saved planner locations."));
        };
      }
    },
  );
}

/** Loads temporary-to-ESI structure IDs for reconciling older imported plans. */
export async function loadStructureLocationAliases(): Promise<Map<number, number>> {
  const database = await getPlanningDatabase();
  return new Promise<Map<number, number>>((resolve, reject) => {
    const request = database
      .transaction(plannerPreferencesStoreName, "readonly")
      .objectStore(plannerPreferencesStoreName)
      .get(structureLocationAliasesKey);
    request.onsuccess = () => {
      const aliases = new Map<number, number>();
      const stored: unknown = request.result;
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        for (const [oldId, newId] of Object.entries(stored)) {
          const parsedOldId = Number(oldId);
          if (
            Number.isSafeInteger(parsedOldId)
            && parsedOldId < 0
            && Number.isSafeInteger(newId)
            && Number(newId) > 0
          ) {
            aliases.set(parsedOldId, Number(newId));
          }
        }
      }
      resolve(aliases);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Could not load migrated structure identities."));
    };
  });
}

export async function saveStructures(structures: KnownStructure[]) {
  const normalizedStructures = assignPlannerLocationIds(structures);
  saveLocalStructures(normalizedStructures);
  try {
    const database = await getPlanningDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(structureStoreName, "readwrite");
      transaction.objectStore(structureStoreName).put(normalizedStructures, structureKey);
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error("Could not save known structures."));
      };
    });
  }
  catch {}
}
