import assert from "node:assert/strict";
import test from "node:test";
import { SimulationAllocator } from "./allocator";
import type { SimulationLedgerAccount } from "./ledger";
import type { SimulatorInventory } from "./sourceLots";

const account: SimulationLedgerAccount = {
  locationId: 20,
  typeId: 34,
};

const inventory: SimulatorInventory = {
  itemLots: [
    {
      lotId: "local",
      typeId: 34,
      name: "Tritanium",
      quantity: 4,
      locationId: 20,
      unitVolume: 0.01,
      horizon: "now",
      source: "asset",
      eligibleForReprocessing: false,
    },
    {
      lotId: "remote",
      typeId: 34,
      name: "Tritanium",
      quantity: 8,
      locationId: 30,
      unitVolume: 0.01,
      horizon: "now",
      source: "asset",
      eligibleForReprocessing: false,
    },
  ],
  blueprintLots: [
    {
      lotId: "bpc",
      itemId: 99,
      typeId: 100,
      name: "Test Blueprint",
      kind: "bpc",
      runs: 5,
      materialEfficiency: 10,
      timeEfficiency: 20,
      locationId: 20,
      inUse: false,
      horizon: "now",
    },
  ],
  unresolvedLotCount: 0,
};

void test("claims local stock before remote stock and creates an exact haul", () => {
  const allocator = new SimulationAllocator(inventory, []);
  const claim = allocator.claimOrdinarySupply(34, 10, 20, account, "job");
  assert.deepEqual(claim, { local: 4, remote: 6, future: 0, futureReservations: [] });
  assert.equal(allocator.haulingTasks[0].quantity, 6);
  assert.equal(allocator.remainingItemQuantity("remote"), 2);
});

void test("previews each physical lot once before remote activity demand", () => {
  const allocator = new SimulationAllocator(inventory, []);

  assert.equal(allocator.previewOrdinarySupply(34, 4, 20), 4);
  assert.equal(allocator.previewOrdinarySupply(34, 8, 40), 8);
  assert.equal(allocator.previewOrdinarySupply(34, 1, 30), 0);
  assert.equal(allocator.remainingItemQuantity("local"), 4);
  assert.equal(allocator.remainingItemQuantity("remote"), 8);
  assert.deepEqual(allocator.transactions, []);
});

void test("shares depleted preview quantities across cached destination cursors", () => {
  const allocator = new SimulationAllocator(inventory, []);

  assert.equal(allocator.previewOrdinarySupply(34, 1, 20), 1);
  assert.equal(allocator.previewOrdinarySupply(34, 4, 40), 4);
  assert.equal(allocator.previewOrdinarySupply(34, 4, 20), 4);
  assert.equal(allocator.previewOrdinarySupply(34, 3, 40), 3);
  assert.equal(allocator.previewOrdinarySupply(34, 1, 20), 0);
  assert.equal(allocator.previewOrdinarySupply(34, 1, 40), 0);
  assert.equal(allocator.remainingItemQuantity("local"), 4);
  assert.equal(allocator.remainingItemQuantity("remote"), 8);
  assert.deepEqual(allocator.transactions, []);
  assert.deepEqual(allocator.haulingTasks, []);
});

void test("keeps cached preview routes separate and excludes non-input supply", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [
        ...inventory.itemLots,
        { ...inventory.itemLots[0], lotId: "sell-order", source: "market-order", quantity: 100 },
        { ...inventory.itemLots[0], lotId: "unresolved", locationId: undefined, quantity: 100 },
        {
          ...inventory.itemLots[0],
          lotId: "future-output",
          horizon: "after-upstream",
          source: "industry-output",
          activity: "reaction",
          quantity: 5,
        },
      ],
    },
    [{ typeId: 34, fromLocationId: 30, toLocationId: 20 }],
  );

  assert.equal(allocator.previewOrdinarySupply(34, 4, 20), 4);
  assert.equal(allocator.previewOrdinarySupply(34, 10, 20), 5);
  assert.equal(allocator.previewOrdinarySupply(34, 1, 20), 0);
  assert.equal(allocator.previewOrdinarySupply(34, 8, 40), 8);
  assert.equal(allocator.previewOrdinarySupply(34, 1, 40), 0);
  assert.equal(allocator.remainingItemQuantity("remote"), 8);
  assert.equal(allocator.remainingItemQuantity("future-output"), 5);
  assert.deepEqual(allocator.transactions, []);
});

void test("reuses preview ordering without rereading exhausted lots", () => {
  let lotIdReads = 0;
  let orderingReads = 0;
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: Array.from(
        { length: 100 },
        (_, index) => ({
          ...inventory.itemLots[0],
          quantity: 1,
          get lotId(): string {
            lotIdReads += 1;
            return `lot:${String(index).padStart(3, "0")}`;
          },
          get horizon(): "now" {
            orderingReads += 1;
            return "now";
          },
        }),
      ),
    },
    [],
  );
  assert.equal(allocator.previewOrdinarySupply(34, 50, 20), 50);
  lotIdReads = 0;
  orderingReads = 0;
  for (let index = 0; index < 50; index += 1) {
    assert.equal(allocator.previewOrdinarySupply(34, 1, 20), 1);
  }
  assert.equal(orderingReads, 0);
  assert.equal(lotIdReads, 100);
  lotIdReads = 0;
  assert.equal(allocator.previewOrdinarySupply(34, 1, 20), 0);
  assert.equal(lotIdReads, 0);
});

void test("indexes local protection candidates without caching mutable reservation quantities", () => {
  let eligibilityReads = 0;
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: inventory.itemLots.map((lot) => ({
        ...lot,
        get horizon(): "now" {
          eligibilityReads += 1;
          return "now";
        },
        get locationId(): number | undefined {
          eligibilityReads += 1;
          return lot.locationId;
        },
      })),
    },
    [],
  );
  eligibilityReads = 0;
  for (let index = 0; index < 8; index += 1) {
    allocator.reserveActivityDemand(34, 1, 20);
  }
  assert.equal(eligibilityReads, 0);
  allocator.reserveRemoteActivityDemand();
  const stockpileClaim = allocator.claimOrdinarySupply(34, 12, 20, account, "stock");
  const activityClaim = allocator.claimOrdinarySupply(
    34,
    8,
    20,
    account,
    "build",
    undefined,
    "manufacturing",
    "activity-input",
  );
  assert.deepEqual(stockpileClaim, { local: 0, remote: 4, future: 0, futureReservations: [] });
  assert.deepEqual(activityClaim, { local: 4, remote: 4, future: 0, futureReservations: [] });
});

void test("keeps repeated numeric demand indexes separate and reserves in sorted facility order", () => {
  const lowerLocationId = 1_000_000_000_020;
  const higherLocationId = 1_000_000_000_030;
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [34, 35].map((typeId) => ({
        ...inventory.itemLots[0],
        typeId,
        lotId: `remote:${typeId}`,
        locationId: 40,
        quantity: 5,
      })),
    },
    [],
  );

  for (const typeId of [35, 34]) {
    assert.equal(allocator.previewOrdinarySupply(typeId, 2, lowerLocationId), 2);
    assert.equal(allocator.previewOrdinarySupply(typeId, 3, higherLocationId), 3);
    assert.equal(allocator.previewOrdinarySupply(typeId, 1, lowerLocationId), 0);
    for (let repeat = 0; repeat < 2; repeat += 1) {
      allocator.reserveActivityDemand(typeId, 2, higherLocationId);
      allocator.reserveActivityDemand(typeId, 2, lowerLocationId);
    }
  }
  allocator.reserveRemoteActivityDemand();

  for (const typeId of [34, 35]) {
    for (const [locationId, expectedRemote] of [
      [higherLocationId, 1],
      [lowerLocationId, 4],
    ]) {
      const claim = allocator.claimOrdinarySupply(
        typeId,
        4,
        locationId,
        { typeId, locationId },
        `job:${typeId}:${locationId}`,
        undefined,
        "manufacturing",
        "activity-input",
      );
      assert.equal(claim.remote, expectedRemote);
    }
    assert.equal(allocator.remainingItemQuantity(`remote:${typeId}`), 0);
  }
});

void test("protects reserved activity inputs from stockpile demand", () => {
  const allocator = new SimulationAllocator(inventory, []);
  allocator.reserveActivityDemand(34, 4, 20);

  const stockpileClaim = allocator.claimOrdinarySupply(
    34,
    4,
    20,
    account,
    undefined,
    "stockpile",
    "stock",
  );
  const activityClaim = allocator.claimOrdinarySupply(
    34,
    4,
    20,
    account,
    "industry-job",
    undefined,
    "manufacturing",
    "activity-input",
  );

  assert.deepEqual(stockpileClaim, { local: 0, remote: 4, future: 0, futureReservations: [] });
  assert.deepEqual(activityClaim, { local: 4, remote: 0, future: 0, futureReservations: [] });
  assert.equal(allocator.haulingTasks[0].purpose, "stockpile-demand");
  assert.equal(allocator.remainingItemQuantity("local"), 0);
});

void test("protects local stockpile supply from remote activity demand", () => {
  const allocator = new SimulationAllocator(
    { ...inventory, itemLots: [inventory.itemLots[0]] },
    [],
  );
  allocator.reserveLocalStockpileDemand(34, 4, 20);
  allocator.reserveRemoteActivityDemand();

  const activityClaim = allocator.claimOrdinarySupply(
    34,
    4,
    40,
    { ...account, locationId: 40 },
    "remote-industry-job",
    undefined,
    "manufacturing",
    "activity-input",
  );
  const stockpileClaim = allocator.claimOrdinarySupply(
    34,
    4,
    20,
    account,
    undefined,
    "local-stockpile",
    "stock",
    "stockpile-demand",
  );

  assert.deepEqual(activityClaim, { local: 0, remote: 0, future: 0, futureReservations: [] });
  assert.deepEqual(stockpileClaim, { local: 4, remote: 0, future: 0, futureReservations: [] });
});

void test("protects remote activity supply from remote stockpile demand", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [{ ...inventory.itemLots[1], quantity: 4, locationId: 30 }],
    },
    [],
  );
  allocator.reserveActivityDemand(34, 4, 40);
  allocator.reserveRemoteActivityDemand();

  const stockpileClaim = allocator.claimOrdinarySupply(
    34,
    4,
    20,
    account,
    undefined,
    "remote-stockpile",
    "stock",
    "stockpile-demand",
  );
  const activityClaim = allocator.claimOrdinarySupply(
    34,
    4,
    40,
    { ...account, locationId: 40 },
    "remote-industry-job",
    undefined,
    "manufacturing",
    "activity-input",
  );

  assert.deepEqual(stockpileClaim, { local: 0, remote: 0, future: 0, futureReservations: [] });
  assert.deepEqual(activityClaim, { local: 0, remote: 4, future: 0, futureReservations: [] });
});

void test("preserves locally reserved activity inputs from a remote activity claim", () => {
  const allocator = new SimulationAllocator(inventory, []);
  allocator.reserveActivityDemand(34, 4, 20);

  const remoteClaim = allocator.claimOrdinarySupply(
    34,
    8,
    40,
    { ...account, locationId: 40 },
    "remote-industry-job",
    undefined,
    "manufacturing",
    "activity-input",
  );
  const localClaim = allocator.claimOrdinarySupply(
    34,
    4,
    20,
    account,
    "local-industry-job",
    undefined,
    "reaction",
    "activity-input",
  );

  assert.deepEqual(remoteClaim, { local: 0, remote: 8, future: 0, futureReservations: [] });
  assert.deepEqual(localClaim, { local: 4, remote: 0, future: 0, futureReservations: [] });
  assert.equal(allocator.remainingItemQuantity("local"), 0);
  assert.equal(allocator.remainingItemQuantity("remote"), 0);
});

void test("protects local stockpile demand from an earlier remote claim", () => {
  const allocator = new SimulationAllocator(
    { ...inventory, itemLots: [inventory.itemLots[0]] },
    [],
  );
  allocator.reserveLocalStockpileDemand(34, 4, 20);
  allocator.reserveRemoteStockpileDemand();

  const remoteClaim = allocator.claimOrdinarySupply(
    34,
    4,
    30,
    { ...account, locationId: 30 },
    "remote-stockpile",
    "remote",
    "stock",
    "stockpile-demand",
  );
  const localClaim = allocator.claimOrdinarySupply(
    34,
    4,
    20,
    account,
    "local-stockpile",
    "local",
    "stock",
    "stockpile-demand",
  );

  assert.deepEqual(remoteClaim, { local: 0, remote: 0, future: 0, futureReservations: [] });
  assert.deepEqual(localClaim, { local: 4, remote: 0, future: 0, futureReservations: [] });
  assert.equal(allocator.haulingTasks.length, 0);
});

void test("blocks a haul route for every owner", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [
        { ...inventory.itemLots[1], ownerType: "character", ownerId: 7 },
        {
          ...inventory.itemLots[1],
          lotId: "remote-corporation",
          ownerType: "corporation",
          ownerId: 8,
        },
      ],
    },
    [{ typeId: 34, fromLocationId: 30, toLocationId: 20 }],
  );
  assert.deepEqual(
    allocator.claimOrdinarySupply(34, 10, 20, account, "job"),
    { local: 0, remote: 0, future: 0, futureReservations: [] },
  );
  assert.equal(allocator.haulingTasks.length, 0);
});

void test("restricts cross-stockpile hauls only between activity locations", () => {
  const stockpiles = [
    {
      locations: {
        stock: 10,
        manufacturing: 11,
        reactions: 12,
        reprocessing: 13,
        copying: 14,
        invention: 15,
      },
    },
    {
      locations: {
        stock: 20,
        manufacturing: 21,
        reactions: 22,
        reprocessing: 23,
        copying: 24,
        invention: 25,
      },
    },
  ] as const;
  const remoteInventory = {
    ...inventory,
    itemLots: [{ ...inventory.itemLots[1], lotId: "cross-stockpile", locationId: 21 }],
  };
  const blocked = new SimulationAllocator(remoteInventory, [], stockpiles, true);
  assert.deepEqual(
    blocked.claimOrdinarySupply(34, 2, 11, { ...account, locationId: 11 }, "job"),
    {
      local: 0,
      remote: 0,
      future: 0,
      futureReservations: [],
    },
  );
  assert.equal(blocked.haulingTasks.length, 0);
  const blockedBlueprint = new SimulationAllocator(
    {
      ...inventory,
      blueprintLots: [{ ...inventory.blueprintLots[0], locationId: 21 }],
    },
    [],
    stockpiles,
    true,
  );
  assert.deepEqual(
    blockedBlueprint.claimManufacturingBlueprints(
      100,
      1,
      11,
      { ...account, locationId: 11 },
      "job",
      () => 10,
    ),
    [],
  );

  const sharedLocationInventory = {
    ...inventory,
    itemLots: [{ ...inventory.itemLots[1], lotId: "same-stockpile", locationId: 11 }],
  };
  const sameStockpile = new SimulationAllocator(sharedLocationInventory, [], stockpiles, true);
  assert.equal(
    sameStockpile.claimOrdinarySupply(34, 2, 14, { ...account, locationId: 14 }, "job").remote,
    2,
  );

  const unlistedLocationInventory = {
    ...inventory,
    itemLots: [{ ...inventory.itemLots[1], lotId: "unlisted", locationId: 99 }],
  };
  const unlisted = new SimulationAllocator(unlistedLocationInventory, [], stockpiles, true);
  assert.equal(unlisted.claimOrdinarySupply(34, 2, 10, account, "job").remote, 2);

  const endDestinationSource = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [{ ...inventory.itemLots[1], lotId: "end-destination-source", locationId: 20 }],
    },
    [],
    stockpiles,
    true,
  );
  assert.equal(
    endDestinationSource.claimOrdinarySupply(34, 2, 11, { ...account, locationId: 11 }, "job")
      .remote,
    2,
  );
  assert.equal(endDestinationSource.haulingTasks[0].fromLocationId, 20);
  assert.equal(endDestinationSource.haulingTasks[0].toLocationId, 11);

  const endDestinationTarget = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [{ ...inventory.itemLots[1], lotId: "end-destination-target", locationId: 11 }],
    },
    [],
    stockpiles,
    true,
  );
  assert.equal(endDestinationTarget.claimOrdinarySupply(34, 2, 20, account, "job").remote, 2);
  assert.equal(endDestinationTarget.haulingTasks[0].fromLocationId, 11);
  assert.equal(endDestinationTarget.haulingTasks[0].toLocationId, 20);

  const excludedStockDestination = new SimulationAllocator(
    remoteInventory,
    [{ typeId: 34, fromLocationId: 21, toLocationId: 10 }],
    stockpiles,
    true,
  );
  assert.equal(
    excludedStockDestination.claimOrdinarySupply(34, 2, 10, { ...account, locationId: 10 }, "job")
      .remote,
    0,
  );

  const destinationAlsoUsedForActivity = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [{ ...inventory.itemLots[1], locationId: 20 }],
    },
    [],
    [stockpiles[0], { locations: { ...stockpiles[1].locations, reprocessing: 20 } }],
    true,
  );
  assert.equal(
    destinationAlsoUsedForActivity.claimOrdinarySupply(
      34,
      2,
      11,
      { ...account, locationId: 11 },
      "job",
    ).remote,
    0,
  );
});
void test("includes assigned facilities in inter-stockpile haul restrictions", () => {
  const stockpiles = [
    {
      locations: {
        stock: 10,
        manufacturing: 11,
        reactions: 12,
        reprocessing: 13,
        copying: 14,
        invention: 15,
      },
      groupAssignments: { capitalComponents: 16 },
    },
    {
      locations: {
        stock: 20,
        manufacturing: 21,
        reactions: 22,
        reprocessing: 23,
        copying: 24,
        invention: 25,
      },
    },
  ] as const;
  const overrideStationInventory = {
    ...inventory,
    itemLots: [{ ...inventory.itemLots[1], lotId: "assigned-station", locationId: 16 }],
  };

  const blocked = new SimulationAllocator(overrideStationInventory, [], stockpiles, true);
  assert.equal(
    blocked.claimOrdinarySupply(34, 2, 21, { ...account, locationId: 21 }, "job").remote,
    0,
  );

  const sameStockpile = new SimulationAllocator(overrideStationInventory, [], stockpiles, true);
  assert.equal(
    sameStockpile.claimOrdinarySupply(34, 2, 11, { ...account, locationId: 11 }, "job").remote,
    2,
  );
});

void test("protects reserved activity stock from another stockpile's haul", () => {
  const stockpiles = [
    {
      locations: {
        stock: 10,
        manufacturing: 11,
        reactions: 12,
        reprocessing: 13,
        copying: 14,
        invention: 15,
      },
      groupAssignments: { capitalComponents: 16 },
    },
    {
      locations: {
        stock: 20,
        manufacturing: 21,
        reactions: 22,
        reprocessing: 23,
        copying: 24,
        invention: 25,
      },
    },
  ] as const;
  const localInventory = {
    ...inventory,
    itemLots: [{ ...inventory.itemLots[0], lotId: "reserved-at-a", quantity: 2, locationId: 11 }],
  };
  const allocator = new SimulationAllocator(localInventory, [], stockpiles, true);
  allocator.reserveActivityDemand(34, 2, 11);
  allocator.reserveRemoteActivityDemand();

  const competingStockpileClaim = allocator.claimOrdinarySupply(
    34,
    2,
    20,
    { ...account, locationId: 20 },
    "other-stockpile-job",
    "other-stockpile",
    "stock",
    "stockpile-demand",
  );
  assert.deepEqual(
    competingStockpileClaim,
    {
      local: 0,
      remote: 0,
      future: 0,
      futureReservations: [],
    },
  );
  assert.equal(allocator.haulingTasks.length, 0);

  const activityClaim = allocator.claimOrdinarySupply(
    34,
    2,
    11,
    { ...account, locationId: 11 },
    "station-a-job",
    undefined,
    "manufacturing",
    "activity-input",
  );
  assert.equal(activityClaim.local, 2);
});

void test("protects future activity output from another stockpile's haul", () => {
  const stockpiles = [
    {
      locations: {
        stock: 10,
        manufacturing: 11,
        reactions: 12,
        reprocessing: 13,
        copying: 14,
        invention: 15,
      },
    },
    {
      locations: {
        stock: 20,
        manufacturing: 21,
        reactions: 22,
        reprocessing: 23,
        copying: 24,
        invention: 25,
      },
    },
  ] as const;
  const futureInventory = {
    ...inventory,
    itemLots: [
      {
        ...inventory.itemLots[0],
        lotId: "future-at-a",
        quantity: 2,
        locationId: 11,
        horizon: "after-upstream" as const,
        source: "industry-output" as const,
        activity: "manufacturing" as const,
        industryJobId: 123,
        industryJobStatus: "active" as const,
      },
    ],
  };
  const allocator = new SimulationAllocator(futureInventory, [], stockpiles, true);
  allocator.reserveActivityDemand(34, 2, 11);
  allocator.reserveRemoteActivityDemand();

  const competingStockpileClaim = allocator.claimOrdinarySupply(
    34,
    2,
    20,
    { ...account, locationId: 20 },
    "other-stockpile-job",
    "other-stockpile",
    "stock",
    "stockpile-demand",
  );
  assert.equal(competingStockpileClaim.future, 0);

  const activityClaim = allocator.claimOrdinarySupply(
    34,
    2,
    11,
    { ...account, locationId: 11 },
    "station-a-job",
    undefined,
    "manufacturing",
    "activity-input",
  );
  assert.equal(activityClaim.future, 2);
  assert.equal(allocator.remainingItemQuantity("future-at-a"), 0);
});

void test("distinguishes active production from planned future output", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [
        {
          ...inventory.itemLots[0],
          lotId: "active-output",
          quantity: 4,
          horizon: "after-upstream",
          source: "industry-output",
          activity: "manufacturing",
          industryJobId: 123,
          industryJobStatus: "active",
          industryJobEndDate: "2026-01-01T01:00:00.000Z",
        },
        {
          ...inventory.itemLots[0],
          lotId: "planned-output",
          quantity: 4,
          horizon: "after-upstream",
          source: "industry-output",
          activity: "reaction",
          industryJobStatus: "ready",
        },
        {
          ...inventory.itemLots[0],
          lotId: "paused-output",
          quantity: 4,
          horizon: "after-upstream",
          source: "industry-output",
          activity: "manufacturing",
          industryJobStatus: "paused",
        },
      ],
    },
    [],
  );

  const claim = allocator.claimFuture(34, 12, account, "job");

  assert.deepEqual(
    claim.reservations,
    [
      {
        activity: "manufacturing",
        quantity: 4,
        state: "in-production",
        sourceJobId: 123,
        sourceOutputQuantity: 4,
        sourceCompletionAt: "2026-01-01T01:00:00.000Z",
      },
      { activity: "manufacturing", quantity: 4, state: "paused" },
      { activity: "reaction", quantity: 4, state: "planned" },
    ],
  );
});

void test("retains the full output when an active job only supplies part of demand", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [
        {
          ...inventory.itemLots[0],
          lotId: "active-job-output",
          quantity: 32,
          horizon: "after-upstream",
          source: "industry-output",
          activity: "manufacturing",
          industryJobId: 456,
          industryJobStatus: "active",
          industryJobEndDate: "2026-01-01T02:00:00.000Z",
        },
      ],
    },
    [],
  );

  const claim = allocator.claimFuture(34, 29, account, "demanding-job");

  assert.deepEqual(
    claim.reservations,
    [
      {
        activity: "manufacturing",
        quantity: 29,
        state: "in-production",
        sourceJobId: 456,
        sourceOutputQuantity: 32,
        sourceCompletionAt: "2026-01-01T02:00:00.000Z",
      },
    ],
  );
});

void test("does not claim future output across an excluded route", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [
        {
          ...inventory.itemLots[0],
          lotId: "remote-future-output",
          quantity: 4,
          locationId: 30,
          horizon: "after-upstream",
          source: "industry-output",
          activity: "manufacturing",
          industryJobId: 789,
          industryJobStatus: "active",
        },
      ],
    },
    [{ typeId: 34, fromLocationId: 30, toLocationId: 20 }],
  );

  assert.deepEqual(allocator.availability(34, 20), { local: 0, remote: 0, future: 0 });
  assert.deepEqual(
    allocator.claimFuture(34, 4, account, "demanding-job"),
    {
      quantity: 0,
      reservations: [],
    },
  );
});

void test("claims remote future output with a completion haul", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [
        {
          ...inventory.itemLots[0],
          lotId: "remote-active-output",
          quantity: 5_760,
          locationId: 30,
          horizon: "after-upstream",
          source: "industry-output",
          activity: "reaction",
          industryJobId: 123,
          industryJobStatus: "active",
          industryJobEndDate: "2026-01-01T02:00:00.000Z",
        },
      ],
    },
    [],
  );

  const claim = allocator.claimOrdinarySupply(34, 5_589, 20, account, "stockpile-demand");

  assert.equal(claim.local, 0);
  assert.equal(claim.remote, 0);
  assert.equal(claim.future, 5_589);
  assert.equal(allocator.haulingTasks[0]?.purpose, "completion");
  assert.equal(allocator.haulingTasks[0]?.quantity, 5_589);
  assert.equal(allocator.remainingItemQuantity("remote-active-output"), 171);
  assert.equal(
    allocator.transactions.some((transaction) => transaction.kind === "transfer-commitment"),
    true,
  );
});

void test("reserves future blueprint runs with a completion haul for the print", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      itemLots: [],
      blueprintLots: [
        {
          ...inventory.blueprintLots[0],
          lotId: "remote-in-flight-copy",
          locationId: 30,
          horizon: "after-upstream",
          activity: "copying",
          industryJobId: 456,
          industryJobStatus: "active",
        },
      ],
    },
    [],
  );

  const claims = allocator.claimBlueprintCopyRuns(100, 3, 20, account, "manufacturing-job");

  assert.equal(claims.length, 1);
  assert.equal(claims[0]?.runs, 3);
  assert.equal(claims[0]?.horizon, "after-upstream");
  assert.equal(allocator.haulingTasks[0]?.quantity, 1);
  assert.equal(allocator.haulingTasks[0]?.runsNeeded, 3);
  assert.equal(allocator.haulingTasks[0]?.purpose, "completion");
  assert.equal(
    allocator.transactions.some((transaction) => transaction.kind === "transfer-commitment"),
    true,
  );
});

void test("conserves finite BPC runs across allocations", () => {
  const allocator = new SimulationAllocator(inventory, []);
  const first = allocator.claimManufacturingBlueprints(100, 4, 20, account, "job-1", () => 10);
  const second = allocator.claimManufacturingBlueprints(100, 4, 20, account, "job-2", () => 10);
  assert.equal(
    first.reduce((total, allocation) => total + allocation.runs, 0),
    4,
  );
  assert.equal(
    second.reduce((total, allocation) => total + allocation.runs, 0),
    1,
  );
  assert.equal(allocator.remainingBlueprintRuns("bpc"), 0);
});

void test("indexes blueprint types once instead of scanning unrelated lots for each batch", () => {
  let unrelatedTypeReads = 0;
  const unrelatedLots = Array.from(
    { length: 1_024 },
    (_, index) => ({
      ...inventory.blueprintLots[0],
      lotId: `unrelated:${index}`,
      get typeId(): number {
        unrelatedTypeReads += 1;
        return 1_000 + index;
      },
    }),
  );
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      blueprintLots: [
        ...inventory.blueprintLots,
        { ...inventory.blueprintLots[0], lotId: "original", typeId: 101, kind: "bpo" },
        { ...inventory.blueprintLots[0], lotId: "formula", typeId: 102, kind: "formula" },
        ...unrelatedLots,
      ],
    },
    [],
  );
  unrelatedTypeReads = 0;

  assert.equal(allocator.availableManufacturingBlueprintRuns(100, 20, 10), 5);
  assert.equal(allocator.availableBlueprintCopyRuns(100, 20, 10), 5);
  assert.equal(allocator.reserveBlueprintCopyRuns(100, 1, 20), 1);
  assert.deepEqual(
    allocator.previewManufacturingBlueprints(100, 5, 20, () => 2),
    [
      { runs: 2, materialEfficiency: 10 },
      { runs: 2, materialEfficiency: 10 },
    ],
  );
  assert.deepEqual(
    allocator
      .claimManufacturingBlueprints(100, 4, 20, account, "build", () => 2)
      .map((claim) => claim.runs),
    [2, 2],
  );
  assert.equal(allocator.claimBlueprintCopyRuns(100, 1, 20, account, "invent")[0]?.runs, 1);
  assert.equal(allocator.remainingBlueprintRuns("bpc"), 0);
  allocator.reserveReusableBlueprintOriginal(101, 20);
  assert.equal(
    allocator.claimReusableBlueprintOriginal(101, 20, account, "copy")?.lotId,
    "original",
  );
  assert.equal(allocator.hasAvailableReactionFormula(102, 20), true);
  assert.equal(allocator.claimReactionFormula(102, 20, account, "react")?.lotId, "formula");
  assert.equal(unrelatedTypeReads, 0);
});

void test("reuses blueprint route ordering but observes live preview and claimed destinations", () => {
  let eligibilityReads = 0;
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      blueprintLots: [
        {
          ...inventory.blueprintLots[0],
          get inUse(): boolean {
            eligibilityReads += 1;
            return false;
          },
        },
      ],
    },
    [],
  );

  assert.deepEqual(
    allocator.previewManufacturingBlueprints(100, 0, 40, () => 2),
    [],
  );
  assert.deepEqual(
    allocator.previewManufacturingBlueprints(100, 1, 30, () => 2),
    [{ runs: 1, materialEfficiency: 10 }],
  );
  eligibilityReads = 0;
  assert.deepEqual(
    allocator.previewManufacturingBlueprints(100, 4, 30, () => 2),
    [
      { runs: 2, materialEfficiency: 10 },
      { runs: 2, materialEfficiency: 10 },
    ],
  );
  assert.deepEqual(
    allocator.previewManufacturingBlueprints(100, 1, 30, () => 2),
    [],
  );
  assert.equal(eligibilityReads, 0);
  assert.deepEqual(
    allocator.previewManufacturingBlueprints(100, 1, 40, () => 2),
    [],
  );

  const claims = allocator.claimManufacturingBlueprints(100, 3, 40, account, "build", () => 2);
  assert.deepEqual(
    claims.map(({ runs }) => runs),
    [2, 1],
  );
  assert.deepEqual(
    allocator.claimManufacturingBlueprints(100, 1, 30, account, "elsewhere", () => 2),
    [],
  );
  assert.equal(allocator.remainingBlueprintRuns("bpc"), 2);
});

void test("does not split one physical BPC across different facilities", () => {
  const preview = new SimulationAllocator(inventory, []);
  assert.deepEqual(
    preview.previewManufacturingBlueprints(100, 3, 30, () => 10),
    [{ runs: 3, materialEfficiency: 10 }],
  );
  assert.deepEqual(
    preview.previewManufacturingBlueprints(100, 2, 40, () => 10),
    [],
  );

  const allocator = new SimulationAllocator(inventory, []);
  const first = allocator.claimManufacturingBlueprints(
    100,
    3,
    30,
    {
      locationId: 30,
      typeId: 100,
    },
    "job-one",
    () => 10,
  );
  const second = allocator.claimManufacturingBlueprints(
    100,
    2,
    40,
    {
      locationId: 40,
      typeId: 100,
    },
    "job-two",
    () => 10,
  );
  assert.equal(
    first.reduce((total, allocation) => total + allocation.runs, 0),
    3,
  );
  assert.deepEqual(second, []);
  assert.deepEqual(
    allocator.haulingTasks.map((task) => task.toLocationId),
    [30],
  );
});

void test("sums allocated BPC runs when one copy serves multiple jobs", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      blueprintLots: [{ ...inventory.blueprintLots[0], locationId: 30 }],
    },
    [],
  );
  allocator.claimManufacturingBlueprints(100, 2, 20, account, "job-1", () => 10);
  allocator.claimManufacturingBlueprints(100, 3, 20, account, "job-2", () => 10);

  assert.equal(allocator.haulingTasks.length, 1);
  assert.equal(allocator.haulingTasks[0]?.quantity, 1);
  assert.equal(allocator.haulingTasks[0]?.runsNeeded, 5);
});

void test("records only allocated runs for a BPO haul", () => {
  const bpo = {
    ...inventory.blueprintLots[0],
    lotId: "remote-bpo",
    kind: "bpo" as const,
    runs: Number.MAX_SAFE_INTEGER,
    locationId: 30,
  };
  const allocator = new SimulationAllocator({ ...inventory, blueprintLots: [bpo] }, []);

  allocator.claimManufacturingBlueprints(100, 99, 20, account, "job", () => 100);

  assert.equal(allocator.haulingTasks.length, 1);
  assert.equal(allocator.haulingTasks[0]?.quantity, 1);
  assert.equal(allocator.haulingTasks[0]?.runsNeeded, 99);
  assert.deepEqual(
    allocator.transactions.find((transaction) => transaction.kind === "blueprint-run-supply"),
    {
      id: "blueprint-run-supply:2",
      kind: "blueprint-run-supply",
      account: { locationId: 20, typeId: 100 },
      quantity: 99,
      horizon: "after-hauling",
      demandingJobId: "job",
    },
  );
});

void test("uses BPCs for manufacturing before a reusable BPO when copies cover demand", () => {
  const copy = { ...inventory.blueprintLots[0], runs: 8 };
  const bpo = {
    ...inventory.blueprintLots[0],
    lotId: "local-bpo",
    kind: "bpo" as const,
    locationId: 20,
  };
  const allocator = new SimulationAllocator({ ...inventory, blueprintLots: [copy, bpo] }, []);

  assert.equal(allocator.reserveBlueprintCopyRuns(100, 3, 20), 3);
  const allocations = allocator.claimManufacturingBlueprints(100, 5, 20, account, "job", () => 10);
  const invention = allocator.claimBlueprintCopyRuns(100, 3, 20, account, "invention-job");

  assert.deepEqual(
    allocations.map((allocation) => [allocation.blueprintKind, allocation.runs]),
    [["bpc", 5]],
  );
  assert.equal(
    invention.reduce((total, allocation) => total + allocation.runs, 0),
    3,
  );
  assert.equal(allocator.haulingTasks.length, 0);
  assert.equal(
    allocator.transactions.some((transaction) => transaction.kind === "blueprint-run-supply"),
    false,
  );
});

void test("hauls all 128 demanded runs from available BPC lots instead of a remote BPO", () => {
  const copies = Array.from(
    { length: 5 },
    (_, index) => ({
      ...inventory.blueprintLots[0],
      lotId: `copy-${index}`,
      itemId: 100 + index,
      runs: 40,
      locationId: 30,
    }),
  );
  const bpo = {
    ...inventory.blueprintLots[0],
    lotId: "remote-bpo",
    kind: "bpo" as const,
    runs: Number.MAX_SAFE_INTEGER,
    locationId: 30,
  };
  const allocator = new SimulationAllocator({ ...inventory, blueprintLots: [...copies, bpo] }, []);

  const allocations = allocator.claimManufacturingBlueprints(
    100,
    128,
    20,
    account,
    "job",
    () => 200,
  );

  assert.equal(
    allocations.reduce((total, allocation) => total + allocation.runs, 0),
    128,
  );
  assert.equal(
    allocations.every((allocation) => allocation.blueprintKind === "bpc"),
    true,
  );
  assert.equal(
    allocator.haulingTasks.reduce((total, task) => total + (task.runsNeeded ?? 0), 0),
    128,
  );
  assert.equal(
    allocator.haulingTasks.some((task) => task.blueprintKind === "bpo"),
    false,
  );
});

void test("protects invention BPC runs from manufacturing allocation", () => {
  const bpo = {
    ...inventory.blueprintLots[0],
    lotId: "local-bpo",
    kind: "bpo" as const,
    locationId: 20,
  };
  const allocator = new SimulationAllocator(
    { ...inventory, blueprintLots: [inventory.blueprintLots[0], bpo] },
    [],
  );

  assert.equal(allocator.reserveBlueprintCopyRuns(100, 3, 20), 3);
  const manufacturing = allocator.claimManufacturingBlueprints(
    100,
    5,
    20,
    account,
    "manufacturing-job",
    () => 10,
  );
  const invention = allocator.claimBlueprintCopyRuns(100, 3, 20, account, "invention-job");

  assert.deepEqual(
    manufacturing.map((allocation) => [allocation.blueprintKind, allocation.runs]),
    [
      ["bpc", 2],
      ["bpo", 3],
    ],
  );
  assert.equal(
    invention.reduce((total, allocation) => total + allocation.runs, 0),
    3,
  );
  assert.equal(allocator.remainingBlueprintRuns("bpc"), 0);
  assert.equal(allocator.haulingTasks.length, 0);
});

void test("prefers a blueprint with enough runs for the full batch", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      blueprintLots: [
        { ...inventory.blueprintLots[0], lotId: "first", runs: 3, materialEfficiency: 10 },
        { ...inventory.blueprintLots[0], lotId: "second", runs: 5, materialEfficiency: 9 },
      ],
    },
    [],
  );
  const allocations = allocator.claimManufacturingBlueprints(100, 5, 20, account, "job", () => 10);
  assert.equal(
    allocations.reduce((total, allocation) => total + allocation.runs, 0),
    5,
  );
  assert.equal(allocations[0]?.blueprintItemId, inventory.blueprintLots[0]?.itemId);
  assert.equal(allocator.remainingBlueprintRuns("first"), 3);
  assert.equal(allocator.remainingBlueprintRuns("second"), 0);
});

void test("preserves blueprint names on blueprint hauls", () => {
  const allocator = new SimulationAllocator(
    {
      ...inventory,
      blueprintLots: [{ ...inventory.blueprintLots[0], locationId: 30 }],
    },
    [],
  );
  allocator.claimManufacturingBlueprints(100, 1, 20, account, "job", () => 10);
  assert.equal(allocator.haulingTasks[0].typeName, "Test Blueprint");
  assert.equal(allocator.haulingTasks[0].blueprintKind, "bpc");
  assert.equal(allocator.haulingTasks[0].runsNeeded, 1);
});
