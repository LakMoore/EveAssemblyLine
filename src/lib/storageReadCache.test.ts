import assert from "node:assert/strict";
import test from "node:test";
import { invalidateStorageReads, readStorageValue, withStorageReadCache } from "./storageReadCache";

void test("request-local reads coalesce and return independent values", async () => {
  let reads = 0;
  const load = () => {
    reads += 1;
    return Promise.resolve({ ids: [1] });
  };
  await withStorageReadCache(async () => {
    const [first, second] = await Promise.all([
      readStorageValue("characters", load),
      withStorageReadCache(() => readStorageValue("characters", load)),
    ]);
    first.ids.push(2);
    assert.deepEqual(second.ids, [1]);
    assert.equal(reads, 1);
    invalidateStorageReads();
    await readStorageValue("characters", load);
    assert.equal(reads, 2);
    await readStorageValue("characters", load, true);
    assert.equal(reads, 3);
  });
  await withStorageReadCache(() => readStorageValue("characters", load));
  assert.equal(reads, 4);
});

void test("concurrent requests never share authorization reads", async () => {
  const results = await Promise.all(
    [1, 2].map((id) =>
      withStorageReadCache(() => readStorageValue("session", () => Promise.resolve(id))),
    ),
  );
  assert.deepEqual(results, [1, 2]);
});

void test("failed reads can be retried within the same request", async () => {
  await withStorageReadCache(async () => {
    await assert.rejects(
      readStorageValue("record", () => Promise.reject(new Error("unavailable"))),
    );
    assert.equal(await readStorageValue("record", () => Promise.resolve(42)), 42);
  });
});
