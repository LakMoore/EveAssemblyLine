import assert from "node:assert/strict";
import test from "node:test";
import { loadFittings } from "./fittings";

void test("shares a missing-list fetch and reuses the persistent cache without expiration", async () => {
  const data = { collectionId: "search-collection", fittings: [] };
  let cached: (typeof data & { cachedAt: string }) | null = null;
  let requests = 0;
  const services = {
    cached: () => Promise.resolve(cached),
    fetch: () => {
      requests++;
      cached = { ...data, cachedAt: "2000-01-01T00:00:00.000Z" };
      return Promise.resolve(data);
    },
  };
  const first = loadFittings("search-scope", "search-collection", services);
  const second = loadFittings("search-scope", "search-collection", services);
  assert.equal(first, second);
  assert.deepEqual(await first, data);
  await loadFittings("search-scope", "search-collection", services);
  assert.equal(requests, 1);
});

void test("does not cache failed or mismatched fitting summaries", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => {
    requests++;
    if (requests === 1) {
      return Promise.resolve(Response.json({ error: "Unavailable" }, { status: 503 }));
    }
    return Promise.resolve(Response.json({ collectionId: "wrong-collection", fittings: [] }));
  };
  try {
    await assert.rejects(loadFittings("retry-scope", "expected"), /Unavailable/);
    await assert.rejects(loadFittings("retry-scope", "expected"), /collection changed/);
    await assert.rejects(loadFittings("retry-scope", "expected"), /collection changed/);
    assert.equal(requests, 3);
  }
  finally {
    globalThis.fetch = originalFetch;
  }
});

void test("searches see refreshed and locally mutated summaries from the shared cache", async () => {
  const fitting = {
    name: "Search test",
    shipTypeId: 123,
    id: "9a1fdfb8-28f7-44b9-9b48-0747e0b0c572",
    updatedAt: "2026-11-04T00:00:00.000Z",
    revision: 1,
  };
  let fittings = [fitting];
  const services = {
    cached: () => Promise.resolve({ collectionId: "shared", fittings, cachedAt: "cached" }),
    fetch: () => Promise.reject(new Error("Cached summaries must not be refetched.")),
  };
  assert.deepEqual((await loadFittings("shared-scope", "shared", services)).fittings, [fitting]);
  fittings = [{ ...fitting, name: "Refreshed name" }];
  assert.equal(
    (await loadFittings("shared-scope", "shared", services)).fittings[0]?.name,
    "Refreshed name",
  );
  fittings = [];
  assert.deepEqual((await loadFittings("shared-scope", "shared", services)).fittings, []);
});
