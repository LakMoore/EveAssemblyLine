import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRefreshUnits,
  RefreshCoordinator,
  RefreshBatchCache,
  runRefreshUnits,
  type RefreshUnit,
} from "./refreshOrchestration";

void test("creates one personal unit per character and one corporation unit per eligible corporation", () => {
  const units = buildRefreshUnits([
    {
      characterId: 10,
      corporationId: 100,
      hasDirectorRole: true,
      corporationSupportEnabled: true,
    },
    {
      characterId: 10,
      corporationId: 100,
      hasDirectorRole: true,
      corporationSupportEnabled: true,
    },
    {
      characterId: 11,
      corporationId: 100,
      hasDirectorRole: true,
      corporationSupportEnabled: true,
    },
    { characterId: 12, corporationId: 200, hasDirectorRole: false },
    { characterId: 13, hasDirectorRole: false },
  ]);

  assert.deepEqual(
    units,
    [
      {
        key: "corporation:100",
        kind: "corporation",
        ownerId: 100,
      },
      {
        key: "character:10",
        kind: "character",
        ownerId: 10,
      },
      {
        key: "character:11",
        kind: "character",
        ownerId: 11,
      },
      {
        key: "character:12",
        kind: "character",
        ownerId: 12,
      },
      {
        key: "character:13",
        kind: "character",
        ownerId: 13,
      },
    ],
  );
});

void test("creates a corporation unit for an opted-in non-director collection", () => {
  const units = buildRefreshUnits([
    {
      characterId: 20,
      corporationId: 100,
      hasDirectorRole: false,
      corporationSupportEnabled: true,
    },
  ]);

  assert.deepEqual(
    units.map((unit) => unit.key),
    ["corporation:100", "character:20"],
  );
});

void test("runs each unit once, limits concurrency, and reports partial failures", async () => {
  const units: RefreshUnit[] = [
    { key: "character:1", kind: "character", ownerId: 1 },
    { key: "character:1", kind: "character", ownerId: 1 },
    { key: "character:2", kind: "character", ownerId: 2 },
    { key: "corporation:3", kind: "corporation", ownerId: 3 },
  ];
  const started: string[] = [];
  const settled: string[] = [];
  let active = 0;
  let maximumActive = 0;

  const results = await runRefreshUnits(
    units,
    async (unit) => {
      started.push(unit.key);
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active -= 1;
      if (unit.key === "character:2") throw new Error("character failed");
    },
    {
      concurrency: 2,
      onSettled: (result) => settled.push(`${result.unit.key}:${result.success}`),
    },
  );

  assert.equal(maximumActive, 2);
  assert.deepEqual(started.sort(), ["character:1", "character:2", "corporation:3"]);
  assert.deepEqual(
    results.map((result) => [result.unit.key, result.success]).sort(),
    [
      ["character:1", true],
      ["character:2", false],
      ["corporation:3", true],
    ],
  );
  assert.deepEqual(settled.sort(), ["character:1:true", "character:2:false", "corporation:3:true"]);
});

void test("coalesces overlapping work for the same owner across sessions", async () => {
  const coordinator = new RefreshCoordinator();
  let calls = 0;
  const result = { refreshed: true };
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const work = async () => {
    calls += 1;
    await blocked;
    return result;
  };

  const first = coordinator.run("character:10", work);
  const second = coordinator.run("character:10", work);
  assert.strictEqual(first, second);
  release();

  assert.strictEqual(await first, result);
  assert.strictEqual(await second, result);
  assert.equal(calls, 1);
});

void test("shares an in-flight failure with every caller", async () => {
  const coordinator = new RefreshCoordinator();
  const failure = new Error("refresh failed");
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const work = async () => {
    await blocked;
    throw failure;
  };

  const first = coordinator.run("corporation:20", work);
  const second = coordinator.run("corporation:20", work);
  assert.strictEqual(first, second);
  release();

  await assert.rejects(first, failure);
  await assert.rejects(second, failure);
});

void test("allows a unit to run again after its previous refresh settles", async () => {
  const coordinator = new RefreshCoordinator();
  let calls = 0;

  await coordinator.run(
    "corporation:20",
    () => {
      calls += 1;
      return Promise.resolve();
    },
  );
  await coordinator.run(
    "corporation:20",
    () => {
      calls += 1;
      return Promise.resolve();
    },
  );

  assert.equal(calls, 2);
});

void test("batch calculations share sequential work but isolate sessions and new refreshes", async () => {
  const cache = new RefreshBatchCache<number>(100, 2);
  let calls = 0;
  const work = () => Promise.resolve(++calls);
  const first = cache.run("session-a:batch-one", work, 0);
  assert.equal(await first, 1);
  assert.strictEqual(cache.run("session-a:batch-one", work, 1), first);
  assert.equal(await cache.run("session-b:batch-one", work, 1), 2);
  assert.equal(await cache.run("session-a:batch-two", work, 1), 3);
  assert.equal(await cache.run("session-a:batch-one", work, 2), 4);
  assert.equal(await cache.run("session-a:batch-one", work, 103), 5);
});

void test("failed batch calculations do not poison a refresh retry", async () => {
  const cache = new RefreshBatchCache<number>();
  await assert.rejects(cache.run("batch", () => Promise.reject(new Error("unavailable"))));
  assert.equal(await cache.run("batch", () => Promise.resolve(42)), 42);
});
