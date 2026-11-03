import assert from "node:assert/strict";
import test from "node:test";
import type { KnownStructure } from "./preferences";
import {
  isKnownStructureLocation,
  mergeKnownStockLocations,
  stockLocationId,
  type StockRecord,
} from "./stockStore";

/** Creates a nominated structure without character or ESI access. */
function localStructure(id: string): KnownStructure {
  return {
    id,
    plannerLocationId: -1,
    systemId: 30000142,
    systemName: "Jita",
    type: "Astrahus",
    typeId: 35832,
    size: "Medium",
    name: `Structure ${id}`,
    rigTypeIds: [],
  };
}

void test("lists empty known structures alongside nominated stations without ESI", () => {
  const station: StockRecord = {
    systemId: 30000142,
    systemName: "Jita",
    structureId: "60003760",
    structureName: "Jita station",
    items: [],
  };
  const locations = mergeKnownStockLocations([station], [localStructure("local:a")]);
  assert.equal(locations.length, 2);
  assert.equal(locations[0], station);
  assert.equal(locations[1].structureId, "local:a");
  assert.equal(locations[1].source, undefined);
  assert.deepEqual(locations[1].items, []);
  assert.deepEqual(mergeKnownStockLocations(locations, [localStructure("local:a")]), locations);
});

void test("preserves manual stock and updates known structure names without duplicate rows", () => {
  const structure = localStructure("local:a");
  const items = [{ typeId: 34, name: "Tritanium", quantity: 250 }];
  const record: StockRecord = {
    systemId: structure.systemId,
    systemName: "Old system name",
    structureId: structure.id,
    structureName: "Old structure name",
    items,
  };
  const locations = mergeKnownStockLocations([record], [structure]);
  assert.equal(locations.length, 1);
  assert.equal(locations[0].structureName, structure.name);
  assert.equal(locations[0].systemName, structure.systemName);
  assert.equal(locations[0].items, items);
  assert.equal(locations[0].source, undefined);
  assert.equal(record.structureName, "Old structure name");
});

void test("recognizes ESI and local structure aliases without replacing stock sources", () => {
  const structure = { ...localStructure("local:a"), esiStructureId: 1000000000001 };
  for (const structureId of [structure.id, String(structure.esiStructureId)]) {
    const record: StockRecord = {
      systemId: structure.systemId,
      systemName: structure.systemName,
      structureId,
      structureName: "Cached name",
      source: "esi",
      items: [{ typeId: 34, name: "Tritanium", quantity: 10 }],
    };
    const locations = mergeKnownStockLocations([record], [structure]);
    assert.equal(locations.length, 1);
    assert.equal(locations[0].source, "esi");
    assert.equal(locations[0].structureId, structureId);
    assert.equal(locations[0].items, record.items);
  }
  const [empty] = mergeKnownStockLocations([], [structure]);
  assert.equal(empty.structureId, String(structure.esiStructureId));
  assert.equal(empty.source, undefined);
  assert.deepEqual(empty.items, []);
});

void test("uses distinct stable IDs for local structures sharing one solar system", () => {
  const structures = [
    localStructure("local:a"),
    { ...localStructure("local:b"), plannerLocationId: -2 },
  ];
  const locations = mergeKnownStockLocations([], structures);
  assert.equal(stockLocationId(locations[0], structures), -1);
  assert.equal(stockLocationId(locations[1], structures), -2);
  assert.equal(stockLocationId({ ...locations[0], structureId: "60003760" }, structures), 60003760);
  assert.equal(stockLocationId({ ...locations[0], structureId: null }, structures), 30000142);
});

void test("protects known structures from location removal across local and ESI identities", () => {
  const structures = [
    localStructure("local:a"),
    { ...localStructure("local:b"), plannerLocationId: undefined, esiStructureId: 1000000000001 },
  ];
  const [location] = mergeKnownStockLocations([], structures);
  for (const structureId of ["local:a", "-1", "local:b", "1000000000001"]) {
    assert.equal(isKnownStructureLocation({ ...location, structureId }, structures), true);
  }
  assert.equal(
    isKnownStructureLocation({ ...location, structureId: "60003760" }, structures),
    false,
  );
  assert.equal(isKnownStructureLocation({ ...location, structureId: null }, structures), false);
});
