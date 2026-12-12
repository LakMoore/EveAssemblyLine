import assert from "node:assert/strict";
import test from "node:test";
import type { KnownStructure } from "./preferences";
import type { ClientPlanStockpile } from "./types";
import {
  migrateExcludedLocationIds,
  migratePlannerLocationIds,
  migrateStockpileLocationIds,
  reconcileStructureIdentities,
} from "./structureReconciliation";

function localStructure(id: string, overrides: Partial<KnownStructure> = {}): KnownStructure {
  return {
    id,
    plannerLocationId: -2,
    systemId: 30000142,
    systemName: "Siseide",
    type: "Astrahus",
    typeId: 35832,
    size: "Medium",
    name: "Proof-of-Work Forge",
    rigTypeIds: [37180],
    allowCapitalBuilds: true,
    ...overrides,
  };
}

const esiStructure = {
  structureId: 1_055_354_926_818,
  name: "Siseide - Proof-of-Work Forge",
  systemId: 30000142,
  systemName: "Siseide",
  type: "Astrahus",
};

void test("upgrades an unambiguous local structure and preserves its configuration", () => {
  const local = localStructure("local:forge");
  const result = reconcileStructureIdentities([local], [esiStructure]);
  const expectedStructure = { ...local, esiStructureId: esiStructure.structureId };
  delete expectedStructure.plannerLocationId;

  assert.equal(result.locationIdMap.get(-2), esiStructure.structureId);
  assert.deepEqual(result.structureIdMap.get("local:forge"), String(esiStructure.structureId));
  assert.deepEqual(result.structures, [expectedStructure]);
  assert.equal("plannerLocationId" in result.structures[0], false);
  assert.equal(
    reconcileStructureIdentities(result.structures, [esiStructure]).locationIdMap.size,
    0,
  );
});

void test("leaves ambiguous, mismatched, and already-claimed structures unchanged", () => {
  const local = localStructure("local:forge");
  const anotherLocal = localStructure("local:duplicate", { plannerLocationId: -3 });
  const anotherEsi = { ...esiStructure, structureId: esiStructure.structureId + 1 };
  assert.equal(
    reconcileStructureIdentities([local], [esiStructure, anotherEsi]).locationIdMap.size,
    0,
  );
  assert.equal(
    reconcileStructureIdentities([local, anotherLocal], [esiStructure]).locationIdMap.size,
    0,
  );
  assert.equal(
    reconcileStructureIdentities([local], [{ ...esiStructure, type: "Keepstar" }]).locationIdMap
      .size,
    0,
  );
  assert.equal(
    reconcileStructureIdentities(
      [local, localStructure("local:esi", { esiStructureId: esiStructure.structureId })],
      [esiStructure],
    ).locationIdMap.size,
    0,
  );
});

void test("migrates stockpile locations, group assignments, planner locations, and exclusions", () => {
  const stockpile: ClientPlanStockpile = {
    id: "stockpile",
    name: "Siseide",
    locations: {
      stock: -2,
      manufacturing: -2,
      reactions: 10,
      reprocessing: -2,
      copying: 10,
      invention: -2,
    },
    groupAssignments: { capitalShips: -2, components: 10 },
    items: [],
  };
  const locationMap = new Map([[-2, esiStructure.structureId]]);
  const [migrated] = migrateStockpileLocationIds([stockpile], locationMap);

  assert.deepEqual(
    migrated.locations,
    {
      stock: esiStructure.structureId,
      manufacturing: esiStructure.structureId,
      reactions: 10,
      reprocessing: esiStructure.structureId,
      copying: 10,
      invention: esiStructure.structureId,
    },
  );
  assert.deepEqual(
    migrated.groupAssignments,
    {
      capitalShips: esiStructure.structureId,
      components: 10,
    },
  );
  assert.deepEqual(
    migratePlannerLocationIds({ manufacturing: -2, reactions: 10, market: -2 }, locationMap),
    { manufacturing: esiStructure.structureId, reactions: 10, market: esiStructure.structureId },
  );
  assert.deepEqual(
    migrateExcludedLocationIds([-2, 10, -2], locationMap),
    [esiStructure.structureId, 10],
  );
});
