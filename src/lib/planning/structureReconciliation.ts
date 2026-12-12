import type { KnownStructure, PlannerLocations } from "./preferences";
import type { ProductionGroupKey } from "./productionGroups";
import type { ClientPlanStockpile } from "./types";

/** The identity fields available for an authorized ESI structure discovered in cached assets. */
export type DiscoveredStructureIdentity = {
  structureId: number;
  name: string;
  systemId?: number;
  systemName?: string;
  type?: string;
};

/** A structure upgrade and the temporary planner IDs whose references must be migrated. */
export type StructureIdentityReconciliation = {
  structures: KnownStructure[];
  locationIdMap: Map<number, number>;
  structureIdMap: Map<string, string>;
};

function normalizedStructureName(name: string, systemName?: string): string {
  const prefix = systemName ? `${systemName} - ` : "";
  const withoutSystemPrefix = name.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())
    ? name.slice(prefix.length)
    : name;
  return withoutSystemPrefix.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/**
 * Upgrades local structure identities only when system, normalized name, type, and uniqueness agree.
 * @param structures Locally configured structures.
 * @param discovered Structures present in authorized cached asset data.
 * @returns Upgraded structure records and their temporary-to-ESI location ID mappings.
 */
export function reconcileStructureIdentities(
  structures: readonly KnownStructure[],
  discovered: readonly DiscoveredStructureIdentity[],
): StructureIdentityReconciliation {
  const localCandidates = structures.map((local) => ({
    local,
    matches: discovered.filter(
      (esi) =>
        local.esiStructureId === undefined
        && Number.isSafeInteger(esi.structureId)
        && esi.structureId > 0
        && esi.systemId === local.systemId
        && normalizedStructureName(esi.name, esi.systemName)
          === normalizedStructureName(local.name, local.systemName)
        && (
          !esi.type
          || esi.type.trim().toLocaleLowerCase() === local.type.trim().toLocaleLowerCase()
        ),
    ),
  }));
  const esiMatchCounts = new Map<number, number>();
  for (const candidate of localCandidates) {
    if (candidate.matches.length === 1) {
      const structureId = candidate.matches[0].structureId;
      esiMatchCounts.set(structureId, (esiMatchCounts.get(structureId) ?? 0) + 1);
    }
  }
  const existingEsiIds = new Set(
    structures.flatMap((structure) =>
      structure.esiStructureId === undefined ? [] : [structure.esiStructureId],
    ),
  );
  const locationIdMap = new Map<number, number>();
  const upgradedIds = new Map<string, number>();
  const structureIdMap = new Map<string, string>();

  for (const candidate of localCandidates) {
    const localId = candidate.local.plannerLocationId;
    if (
      localId === undefined
      || candidate.matches.length !== 1
      || esiMatchCounts.get(candidate.matches[0].structureId) !== 1
      || existingEsiIds.has(candidate.matches[0].structureId)
    ) {
      continue;
    }
    const structureId = candidate.matches[0].structureId;
    locationIdMap.set(localId, structureId);
    upgradedIds.set(candidate.local.id, structureId);
    structureIdMap.set(candidate.local.id, String(structureId));
  }

  const reconciledStructures = structures.map((structure) => {
    const esiStructureId = upgradedIds.get(structure.id);
    if (esiStructureId === undefined) return { ...structure };
    const upgraded = { ...structure, esiStructureId };
    delete upgraded.plannerLocationId;
    return upgraded;
  });
  return { structures: reconciledStructures, locationIdMap, structureIdMap };
}

/** Replaces migrated IDs in every location field carried by a saved planner stockpile. */
export function migrateStockpileLocationIds(
  stockpiles: readonly ClientPlanStockpile[],
  locationIdMap: ReadonlyMap<number, number>,
): ClientPlanStockpile[] {
  return stockpiles.map((stockpile) => {
    const locations = { ...stockpile.locations };
    for (const key of [
      "stock",
      "manufacturing",
      "reactions",
      "reprocessing",
      "copying",
      "invention",
    ] as const) {
      locations[key] = locationIdMap.get(locations[key]) ?? locations[key];
    }

    if (stockpile.groupAssignments === undefined) return { ...stockpile, locations };
    const groupAssignments: Partial<Record<ProductionGroupKey, number>> = {};
    for (const [key, locationId] of Object.entries(stockpile.groupAssignments)) {
      if (typeof locationId !== "number") continue;
      const groupKey = key as ProductionGroupKey;
      groupAssignments[groupKey] = locationIdMap.get(locationId) ?? locationId;
    }
    return { ...stockpile, locations, groupAssignments };
  });
}

/** Replaces matching location IDs in planner-wide facility preferences. */
export function migratePlannerLocationIds(
  locations: unknown,
  locationIdMap: ReadonlyMap<number, number>,
  structures?: readonly KnownStructure[],
): Partial<PlannerLocations> {
  if (!locations || typeof locations !== "object" || Array.isArray(locations)) return {};
  const source: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(locations)) source[key] = value;
  const migrated: Partial<PlannerLocations> = {};
  for (const key of [
    "manufacturing",
    "reactions",
    "market",
    "reprocessing",
    "copying",
    "invention",
  ] as const) {
    const locationId = source[key];
    if (typeof locationId === "number") {
      migrated[key] = locationIdMap.get(locationId) ?? locationId;
    }
  }
  if (structures && Array.isArray(source.structures)) {
    migrated.structures = [...structures];
  }
  return migrated;
}

/** Replaces matching IDs in the set of locations excluded from hauling. */
export function migrateExcludedLocationIds(
  locationIds: readonly number[],
  locationIdMap: ReadonlyMap<number, number>,
): number[] {
  return [...new Set(locationIds.map((locationId) => locationIdMap.get(locationId) ?? locationId))];
}
