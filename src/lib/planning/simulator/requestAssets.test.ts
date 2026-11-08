import assert from "node:assert/strict";
import test from "node:test";
import { defaultSettings } from "@/lib/planning/preferences";
import { createPlannerSimulationRequest, getSharedLocationOptions } from "./plannerRequest";
import { filterSimulationAssetsByTakeAccess, prepareSimulationAssets } from "./requestAssets";
import { simulatorRequestSchema } from "./schema";

void test("prefixes structure options with their systems exactly once and leaves stations unchanged", () => {
  const structure = {
    locationId: 1,
    systemName: "Jita",
    name: "Guru Forge",
    kind: "structure" as const,
    baseYield: 0,
    baseManufacturingMe: 0,
  };
  const station = {
    ...structure,
    locationId: 60_003_760,
    kind: "station" as const,
    name: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
  };
  const options = getSharedLocationOptions(
    [],
    [structure, { ...structure, locationId: 2, name: "Jita - Guru Forge" }, station],
    [],
  );
  assert.deepEqual(
    options.map((option) => option.name),
    ["Jita - Guru Forge", "Jita - Guru Forge", station.name],
  );
});

void test("keeps SDE stations and their systems in anonymous simulator facility profiles", () => {
  const station = {
    locationId: 60_003_760,
    systemId: 30_000_142,
    systemName: "Jita",
    name: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
    kind: "station" as const,
    baseYield: 50,
    baseManufacturingMe: 0,
  };
  assert.deepEqual(
    getSharedLocationOptions([], [station, { ...station, baseYield: 0 }], []),
    [station],
  );
  const request = createPlannerSimulationRequest({
    stockpiles: [
      {
        id: "offline-station",
        name: "Offline station",
        locations: {
          stock: station.locationId,
          manufacturing: station.locationId,
          reactions: station.locationId,
          reprocessing: station.locationId,
          copying: station.locationId,
          invention: station.locationId,
        },
        items: [
          {
            typeId: 34,
            name: "Tritanium",
            quantity: 1,
            me: 0,
            te: 0,
            categoryName: "Minerals",
            fromCompression: false,
          },
        ],
      },
    ],
    stock: [],
    requestReady: true,
    settings: defaultSettings,
    characterStatuses: [],
    language: "en",
    locationOptions: [],
    cachedAssetLocations: [
      station,
      ...Array.from(
        { length: 1000 },
        (_, index) => ({
          ...station,
          locationId: 61_000_000 + index,
        }),
      ),
    ],
    knownStructures: [],
    haulExclusions: [],
    jobs: null,
    includeStock: false,
    simulateSurplus: false,
    allowInterStockpileHauling: false,
    onlyIncludeTakeAccessAssets: false,
    valuationMarket: { regionId: 10000002 },
    valuationCloneState: "omega",
  });
  assert.ok(request);
  assert.deepEqual(
    request.facilityProfiles,
    [
      {
        locationId: station.locationId,
        systemId: station.systemId,
        sizeId: 0,
        buildTypeGroups: {},
      },
    ],
  );
  assert.equal(request.simulation.schedulingEnabled, false);
  assert.deepEqual(
    request.valuationSettings?.facilities,
    [
      {
        locationId: station.locationId,
        systemId: station.systemId,
        locationType: "station",
        rigTypeIds: [],
        taxRates: {},
        costMultipliers: {},
      },
    ],
  );
  assert.ok(simulatorRequestSchema.safeParse(request).success);
});

void test("filters corporation assets without TAKE access and preserves personal assets", () => {
  const filtered = filterSimulationAssetsByTakeAccess([
    { typeId: 1, name: "Personal blueprint", quantity: 1, ownerType: "character" },
    {
      typeId: 2,
      name: "TAKE hangar asset",
      quantity: 1,
      ownerType: "corporation",
      corporationSource: {
        rootLocationId: 10,
        locationFlag: "CorpSAG1",
        containerItemIds: [],
        canTake: true,
        canQuery: true,
      },
    },
    {
      typeId: 3,
      name: "QUERY-only blueprint",
      quantity: 1,
      ownerType: "corporation",
      corporationSource: {
        rootLocationId: 11,
        locationFlag: "CorpSAG2",
        containerItemIds: [],
        canTake: false,
        canQuery: true,
      },
    },
    {
      typeId: 4,
      name: "Corporation blueprint without source permissions",
      quantity: 1,
      ownerType: "corporation",
    },
    {
      typeId: 5,
      name: "Corporation market order",
      quantity: 1,
      ownerType: "corporation",
      source: "marketOrder",
    },
  ]);

  assert.deepEqual(
    filtered.map((item) => item.typeId),
    [1, 2, 5],
  );
});

void test("excludes every non-TAKE corporation hangar source regardless of asset type", () => {
  const queryOnlySource = (containerItemIds: number[]) => ({
    rootLocationId: 10,
    locationFlag: "CorpSAG1",
    containerItemIds,
    canTake: false,
    canQuery: true,
  });
  const filtered = filterSimulationAssetsByTakeAccess([
    {
      typeId: 10,
      name: "Direct hangar item without owner metadata",
      quantity: 1,
      corporationSource: queryOnlySource([]),
    },
    {
      typeId: 11,
      name: "Nested blueprint",
      quantity: 1,
      category: "blueprint",
      corporationSource: queryOnlySource([100]),
    },
    {
      typeId: 12,
      name: "Nested reaction formula",
      quantity: 1,
      category: "reactionformula",
      ownerType: "corporation",
      corporationSource: queryOnlySource([100]),
    },
    {
      typeId: 13,
      name: "TAKE hangar formula",
      quantity: 1,
      category: "reactionformula",
      ownerType: "corporation",
      corporationSource: { ...queryOnlySource([]), canTake: true },
    },
    { typeId: 14, name: "Personal asset", quantity: 1, ownerType: "character" },
  ]);

  assert.deepEqual(
    filtered.map((item) => item.typeId),
    [13, 14],
  );
});

void test("preserves packaged ordinary assets and ships as available stock", () => {
  const prepared = prepareSimulationAssets([
    { typeId: 1, name: "Packaged ordinary item", quantity: 1, isPackaged: true },
    { typeId: 2, name: "Unpackaged", quantity: 2, isPackaged: false },
    { typeId: 3, name: "Packaged ship", quantity: 1, isPackaged: true, isShip: true },
  ]);
  assert.deepEqual(
    prepared.map((item) => item.typeId),
    [1, 2, 3],
  );
});

void test("includes packaged and unpackaged ship contents only from approved holds", () => {
  const prepared = prepareSimulationAssets([
    {
      typeId: 1,
      name: "Cargo item",
      quantity: 1,
      isPackaged: false,
      isContainedByShip: true,
      locationFlag: "Cargo",
    },
    {
      typeId: 2,
      name: "Infrastructure hangar item",
      quantity: 1,
      isPackaged: false,
      isContainedByShip: true,
      locationFlag: "InfrastructureHangar",
    },
    {
      typeId: 3,
      name: "Fitted module",
      quantity: 1,
      isPackaged: false,
      isContainedByShip: true,
      locationFlag: "HiSlot0",
    },
    {
      typeId: 4,
      name: "Packaged cargo item",
      quantity: 1,
      isPackaged: true,
      isContainedByShip: true,
      locationFlag: "Cargo",
    },
    {
      typeId: 5,
      name: "Packaged fitted module",
      quantity: 1,
      isPackaged: true,
      isContainedByShip: true,
      locationFlag: "HiSlot0",
    },
  ]);

  assert.deepEqual(
    prepared.map((item) => item.typeId),
    [1, 2, 4],
  );
});

void test("accepts unpackaged assets from every approved ship hold", () => {
  const allowedHoldFlags = [
    "Cargo",
    "ExpeditionHold",
    "FleetHangar",
    "InfrastructureHangar",
    "MoonMaterialBay",
    "SpecializedAmmoHold",
    "SpecializedAsteroidHold",
    "SpecializedFuelBay",
    "SpecializedGasHold",
    "SpecializedIceHold",
    "SpecializedIndustrialShipHold",
    "SpecializedLargeShipHold",
    "SpecializedMaterialBay",
    "SpecializedMediumShipHold",
    "SpecializedMineralHold",
    "SpecializedOreHold",
    "SpecializedPlanetaryCommoditiesHold",
    "SpecializedSalvageHold",
    "SpecializedShipHold",
    "SpecializedSmallShipHold",
  ];
  const prepared = prepareSimulationAssets(
    allowedHoldFlags.map((locationFlag, index) => ({
      typeId: index + 1,
      name: locationFlag,
      quantity: 1,
      isPackaged: false,
      isContainedByShip: true,
      locationFlag,
    })),
  );

  assert.equal(prepared.length, allowedHoldFlags.length);
});

void test("preserves packaged market orders", () => {
  const prepared = prepareSimulationAssets([
    {
      typeId: 34,
      name: "Tritanium",
      quantity: 81,
      locationId: 10,
      isPackaged: true,
      source: "marketOrder",
    },
  ]);

  assert.deepEqual(
    prepared.map((item) => item.typeId),
    [34],
  );
});

void test("includes corporation sell orders in the simulator request assets", () => {
  const request = createPlannerSimulationRequest({
    stockpiles: [
      {
        id: "stockpile",
        name: "Jita",
        locations: {
          stock: 60003760,
          manufacturing: 60003760,
          reactions: 60003760,
          reprocessing: 60003760,
          copying: 60003760,
          invention: 60003760,
        },
        items: [
          {
            typeId: 34,
            name: "Tritanium",
            quantity: 1,
            me: 0,
            te: 0,
            fromCompression: false,
            categoryName: "Minerals",
          },
        ],
      },
    ],
    stock: [
      {
        typeId: 2117,
        name: "Burst Jammer II",
        quantity: 110,
        sourceLocationId: 60003760,
        ownerType: "corporation",
        ownerId: 98686879,
        marketOrderIssuerId: 2117405992,
        marketOrderSide: "sell",
        source: "marketOrder",
      },
    ],
    requestReady: true,
    settings: defaultSettings,
    characterStatuses: [],
    language: "en",
    locationOptions: [],
    cachedAssetLocations: [],
    knownStructures: [],
    haulExclusions: [],
    jobs: null,
    includeStock: true,
    simulateSurplus: false,
    allowInterStockpileHauling: false,
    onlyIncludeTakeAccessAssets: true,
  });

  assert.deepEqual(
    request?.assets.map(({ typeId, quantity, source, marketOrderSide, ownerType }) => ({
      typeId,
      quantity,
      source,
      marketOrderSide,
      ownerType,
    })),
    [
      {
        typeId: 2117,
        quantity: 110,
        source: "marketOrder",
        marketOrderSide: "sell",
        ownerType: "corporation",
      },
    ],
  );
  assert.equal(request.simulation.schedulingEnabled, false);
  assert.deepEqual(request.simulation.characters, []);
  assert.deepEqual(request.simulation.slots, []);
});

void test("preserves packaged in-flight industry outputs", () => {
  const prepared = prepareSimulationAssets([
    {
      typeId: 57453,
      name: "Carbon Fiber",
      quantity: 154_200,
      locationId: 20,
      rootLocationId: 20,
      category: "item",
      inBuild: true,
      isPackaged: true,
      jobId: 123,
      activityName: "manufacturing",
      industryJobStatus: "active",
    },
    {
      typeId: 34,
      name: "Tritanium",
      quantity: 2,
      locationId: 20,
      rootLocationId: 20,
      category: "item",
      inBuild: true,
      isPackaged: true,
      jobId: 124,
      activityName: "Reactions",
      industryJobStatus: "paused",
    },
  ]);

  assert.deepEqual(
    prepared.map((item) => item.typeId),
    [57453, 34],
  );
});

void test("merges blueprint prints by type, location, and owner", () => {
  const prepared = prepareSimulationAssets([
    {
      typeId: 100,
      name: "Blueprint",
      quantity: 1,
      locationId: 10,
      rootLocationId: 10,
      ownerType: "character",
      ownerId: 7,
      isPackaged: false,
      blueprintPrints: [{ itemId: 101, runs: 5, type: "bpc", me: 4 }],
    },
    {
      typeId: 100,
      name: "Blueprint",
      quantity: 1,
      locationId: 10,
      rootLocationId: 10,
      ownerType: "character",
      ownerId: 7,
      isPackaged: false,
      blueprintPrints: [{ itemId: 102, runs: 8, type: "bpc", me: 10 }],
    },
  ]);
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0]?.quantity, 2);
  assert.deepEqual(
    prepared[0]?.blueprintPrints?.map((print) => print.itemId),
    [101, 102],
  );
  assert.deepEqual(
    prepared[0]?.blueprintPrints?.map((print) => [print.runs, print.me]),
    [
      [5, 4],
      [8, 10],
    ],
  );
});
