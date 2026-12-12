import assert from "node:assert/strict";
import test from "node:test";
import { parseSimulatorRequest, simulatorRequestSchema } from "./schema";

/** Builds the smallest valid request accepted by the simulator boundary. */
function request() {
  return {
    stockpiles: [
      {
        id: "main",
        name: "Main",
        locations: {
          stock: 1,
          manufacturing: 2,
          reactions: 3,
          reprocessing: 4,
          copying: 5,
          invention: 6,
        },
        items: [{ typeId: 587, quantity: 1, me: 0, te: 0, fromCompression: false }],
      },
    ],
    assets: [] as unknown[],
    settings: {
      includeCorporationAssets: true,
      personalSellOrdersAsStock: false,
      allCorporationSellOrdersAsStock: false,
      myCorporationSellOrdersAsStock: false,
      buildBlacklist: [] as number[],
      buyBlacklist: [] as number[],
    },
    simulation: { version: 1 },
  };
}

void test("defaults the simulator policy", () => {
  const parsed = parseSimulatorRequest(request());
  assert.equal(parsed.simulation.simulateSurplus, false);
  assert.equal(parsed.simulation.blockInterStockpileHauling, false);
  assert.equal(parsed.simulation.maxReactionJobDurationHours, 24);
  assert.equal(parsed.simulation.policy.fallbackInventionSkillLevel, 3);
  assert.deepEqual(parsed.simulation.characters, []);
});

void test("accepts an explicit unscheduled request and rejects non-boolean scheduling controls", () => {
  const parsed = parseSimulatorRequest({
    ...request(),
    simulation: { version: 1, schedulingEnabled: false },
  });
  assert.equal(parsed.simulation.schedulingEnabled, false);
  assert.deepEqual(parsed.simulation.slots, []);
  assert.equal(parseSimulatorRequest(request()).simulation.schedulingEnabled, true);
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...request(),
      simulation: { version: 1, schedulingEnabled: "false" },
    }).success,
    false,
  );
});

void test("accepts the inter-stockpile hauling policy", () => {
  const parsed = parseSimulatorRequest({
    ...request(),
    simulation: { version: 1, blockInterStockpileHauling: true },
  });
  assert.equal(parsed.simulation.blockInterStockpileHauling, true);
});

void test("validates the maximum reaction job duration", () => {
  const parsed = parseSimulatorRequest({
    ...request(),
    simulation: { version: 1, maxReactionJobDurationHours: 12 },
  });
  assert.equal(parsed.simulation.maxReactionJobDurationHours, 12);
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...request(),
      simulation: { version: 1, maxReactionJobDurationHours: 0 },
    }).success,
    false,
  );
});

void test("accepts keyed simulation slots and strips legacy per-character capacity", () => {
  const character = {
    characterId: 7,
    systemId: 31_000_001,
    freeSlots: { manufacturing: 1, reactions: 1, science: 1 },
    timeMultipliers: { manufacturing: 1, reactions: 1, copying: 1, invention: 1 },
    skillLevels: {},
  };
  const slot = {
    slotKey: "7:M:0",
    activity: "manufacturing",
    characterId: 7,
    systemId: 31_000_001,
    slotIndex: 0,
    availableAtSeconds: 0,
    installedJobId: 101,
  };
  const parsed = simulatorRequestSchema.safeParse({
    ...request(),
    simulation: { version: 1, characters: [character], slots: [slot] },
  });
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data.simulation.slots, [slot]);
  assert.equal("freeSlots" in parsed.data.simulation.characters[0], false);
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...request(),
      simulation: { version: 1, slots: [{ ...slot, slotKey: "7:R:0" }] },
    }).success,
    false,
  );
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...request(),
      simulation: { version: 1, characters: [character], slots: [slot, slot] },
    }).success,
    false,
  );
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...request(),
      simulation: {
        version: 1,
        characters: [character],
        slots: [{ ...slot, systemId: 31_000_002 }],
      },
    }).success,
    false,
  );
  const legacyCharacterShape = simulatorRequestSchema.safeParse({
    ...request(),
    simulation: {
      version: 1,
      characters: [
        {
          ...character,
          inFlightJobs: [
            { jobId: 101, activity: "manufacturing", remainingSeconds: 60, slotIndex: 0 },
          ],
        },
      ],
    },
  });
  assert.equal(legacyCharacterShape.success, true);
  assert.equal("inFlightJobs" in legacyCharacterShape.data.simulation.characters[0], false);
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...request(),
      simulation: {
        version: 1,
        characters: [{ ...character, systemId: undefined }],
      },
    }).success,
    false,
  );
});

void test("requires a system ID for facility profiles", () => {
  const input = {
    ...request(),
    facilityProfiles: [
      {
        locationId: 20,
        systemId: 30000142,
        sizeId: 1,
        buildTypeGroups: {},
      },
    ],
  };
  assert.equal(simulatorRequestSchema.safeParse(input).success, true);
  const withoutSystem = {
    ...input,
    facilityProfiles: [{ ...input.facilityProfiles[0], systemId: undefined }],
  };
  assert.equal(simulatorRequestSchema.safeParse(withoutSystem).success, false);
});

void test("removes owner identity from simulator haul exclusions", () => {
  const parsed = parseSimulatorRequest({
    ...request(),
    haulExclusions: [
      {
        typeId: 34,
        fromLocationId: 20,
        toLocationId: 10,
        ownerType: "character",
        ownerId: 7,
      },
    ],
  });
  assert.deepEqual(parsed.haulExclusions, [{ typeId: 34, fromLocationId: 20, toLocationId: 10 }]);
});

void test("rejects fractional build quantities", () => {
  const input = request();
  input.stockpiles[0].items[0].quantity = 1.5;
  assert.equal(simulatorRequestSchema.safeParse(input).success, false);
});

void test("normalizes legacy quantities and validates stockpile ranges", () => {
  const legacy = parseSimulatorRequest(request()).stockpiles[0].items[0];
  assert.equal(legacy.minQuantity, 1);
  assert.equal(legacy.maxQuantity, 1);

  const ranged = {
    ...request(),
    stockpiles: [
      {
        ...request().stockpiles[0],
        items: [
          {
            typeId: 587,
            minQuantity: 10,
            maxQuantity: 12,
            me: 0,
            te: 0,
            fromCompression: false,
          },
        ],
      },
    ],
  };
  assert.equal(simulatorRequestSchema.safeParse(ranged).success, true);
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...ranged,
      stockpiles: [
        {
          ...ranged.stockpiles[0],
          items: [{ ...ranged.stockpiles[0].items[0], minQuantity: 13 }],
        },
      ],
    }).success,
    false,
  );
  assert.equal(
    simulatorRequestSchema.safeParse({
      ...ranged,
      stockpiles: [
        {
          ...ranged.stockpiles[0],
          items: [{ ...ranged.stockpiles[0].items[0], maxQuantity: undefined }],
        },
      ],
    }).success,
    false,
  );
});

void test("rejects conflicting build and buy policies", () => {
  const input = request();
  input.settings.buildBlacklist = [34];
  input.settings.buyBlacklist = [34];
  const parsed = simulatorRequestSchema.safeParse(input);
  assert.equal(parsed.success, false);
  assert.ok(!parsed.success);
  assert.match(parsed.error.issues[0].message, /both build and buy/);
});

void test("accepts stockpiles that share a physical activity location", () => {
  const input = request();
  input.stockpiles.push({
    ...input.stockpiles[0],
    id: "shared-facility",
    name: "Shared facility",
  });
  assert.equal(simulatorRequestSchema.safeParse(input).success, true);
});

void test("accepts negative local structure locations and rejects zero", () => {
  const input = {
    ...request(),
    stockpiles: request().stockpiles.map((stockpile) => ({
      ...stockpile,
      locations: { ...stockpile.locations, manufacturing: -1 },
      groupAssignments: { standard: -1 },
    })),
    facilityProfiles: [
      {
        locationId: -1,
        systemId: 30000142,
        sizeId: 1,
        buildTypeGroups: {},
      },
    ],
    assets: [
      {
        typeId: 34,
        quantity: 1,
        locationId: -1,
        rootLocationId: -1,
        sourceLocationId: -1,
      },
    ],
  };
  assert.equal(simulatorRequestSchema.safeParse(input).success, true);
  input.stockpiles[0].locations.reactions = 0;
  assert.equal(simulatorRequestSchema.safeParse(input).success, false);
});

void test("strips asset presentation metadata at the simulator boundary", () => {
  const parsed = parseSimulatorRequest({
    ...request(),
    assets: [
      {
        typeId: 34,
        quantity: 10,
        assembledVolume: 1,
        assemblyLineGroup: "Materials",
        category: "item",
        name: "Tritanium",
        packagedVolume: 0.01,
        sourceSystemName: "Jita",
        blueprintType: "bpo",
        sourceLocationKind: "station",
        techLevel: 1,
        isCargoContainer: true,
        isPackaged: true,
        isShip: true,
      },
    ],
  });
  assert.ok(Array.isArray(parsed.assets));
  const asset = parsed.assets[0];
  assert.ok(asset);
  for (const property of [
    "assembledVolume",
    "assemblyLineGroup",
    "category",
    "name",
    "packagedVolume",
    "sourceSystemName",
    "blueprintType",
    "sourceLocationKind",
    "techLevel",
    "isCargoContainer",
    "isPackaged",
    "isShip",
  ]) {
    assert.equal(property in asset, false, property);
  }
});

void test("accepts only sanitized industry output provenance", () => {
  const parsed = parseSimulatorRequest({
    ...request(),
    assets: [
      {
        typeId: 34,
        quantity: 10,
        inBuild: true,
        jobId: 123,
        industryJobStatus: "active",
        industryJobEndDate: "2026-01-01T01:00:00.000Z",
        activityName: "manufacturing",
        industryOutput: {
          activity: "manufacturing",
          state: "active",
          sourceJobId: 123,
          completionAt: "2026-01-01T01:00:00.000Z",
        },
      },
    ],
  });
  assert.ok(Array.isArray(parsed.assets));
  const asset = parsed.assets[0];
  assert.ok(asset);
  assert.deepEqual(
    asset.industryOutput,
    {
      activity: "manufacturing",
      state: "active",
      sourceJobId: 123,
      completionAt: "2026-01-01T01:00:00.000Z",
    },
  );
  for (const property of [
    "inBuild",
    "jobId",
    "industryJobStatus",
    "industryJobEndDate",
    "activityName",
  ]) {
    assert.equal(property in asset, false, property);
  }
});

void test("accepts unlimited BPO runs and rejects negative BPC runs", () => {
  const bpoInput = request();
  bpoInput.assets = [
    {
      typeId: 691,
      quantity: 1,
      locationId: 2,
      blueprintPrints: [{ itemId: 1, runs: -1, type: "bpo" }],
    },
  ];
  assert.equal(simulatorRequestSchema.safeParse(bpoInput).success, true);

  const bpcInput = request();
  bpcInput.assets = [
    {
      typeId: 691,
      quantity: 1,
      locationId: 2,
      blueprintPrints: [{ itemId: 2, runs: -1, type: "bpc" }],
    },
  ];
  assert.equal(simulatorRequestSchema.safeParse(bpcInput).success, false);
});
