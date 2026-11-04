import assert from "node:assert/strict";
import test from "node:test";
import { createFacilitiesCache } from "./facilitiesCache";
import type { ClientEndpointRecord } from "./refreshCache";
import { emptyActivitiesRequest, type FacilityResponse } from "@/lib/planning/facilities";

/** Supplies isolated browser records and replaceable HTTP responses for cache regressions. */
function createTestCache(
  fetchResponse?: typeof fetch,
  beforeSave?: (key: string) => Promise<void>,
) {
  const records = new Map<string, ClientEndpointRecord>();
  let fetches = 0;
  const cache = createFacilitiesCache({
    read: <Value>(key: string) =>
      Promise.resolve((records.get(key) as ClientEndpointRecord<Value> | undefined) ?? null),
    save: async (key, url, data, _etag, scope) => {
      if (beforeSave) await beforeSave(key);
      records.set(key, { key, url, data, scope, returnedAt: "now", refreshAt: null });
    },
    remove: (key) => {
      records.delete(key);
      return Promise.resolve();
    },
    fetch: (input, init) => {
      fetches++;
      return fetchResponse
        ? fetchResponse(input, init)
        : Promise.resolve(Response.json({ facilities: [] }));
    },
  });
  return { cache, records, fetches: () => fetches };
}

void test("persists facilities by session, collection, and language and coalesces callers", async () => {
  const { cache, fetches } = createTestCache();
  const scope = { snapshotScope: "session", collectionId: "collection" };
  const first = cache.load(scope, "en");
  assert.equal(first, cache.load(scope, "en"));
  await first;
  await cache.load(scope, "en");
  assert.equal(fetches(), 1);
  await cache.load(scope, "en", true);
  assert.equal(fetches(), 2);
  await cache.load({ ...scope, collectionId: "other" }, "en");
  await cache.load({ ...scope, snapshotScope: "other" }, "en");
  await cache.load(scope, "de");
  assert.equal(fetches(), 5);
  await cache.publish(scope, "en", { facilities: [] });
  await cache.load(scope, "en");
  assert.equal(fetches(), 5);
  await cache.load(scope, "de");
  assert.equal(fetches(), 6);
});

void test("rejects malformed or wrong-scope cached responses and retries failed requests", async () => {
  let unavailable = true;
  const { cache, records } = createTestCache(() =>
    Promise.resolve(
      unavailable ? Response.json({}, { status: 503 }) : Response.json({ facilities: [] }),
    ),
  );
  const scope = { snapshotScope: "session", collectionId: "collection" };
  const key = `facilities:${JSON.stringify([scope.snapshotScope, scope.collectionId, "en"])}`;
  records.set(
    key,
    {
      key,
      url: "/api/facilities",
      data: { facilities: [] },
      scope: "other",
      returnedAt: "now",
      refreshAt: null,
    },
  );
  await assert.rejects(cache.load(scope, "en"), /Could not load facilities/);
  const cached = records.get(key);
  assert.ok(cached);
  records.set(key, { ...cached, scope: scope.snapshotScope, data: { facilities: [null] } });
  await assert.rejects(cache.load(scope, "en"), /Could not load facilities/);
  unavailable = false;
  assert.deepEqual(await cache.load(scope, "en"), { facilities: [] });
});

void test("a saved response wins over an older in-flight request", async () => {
  let release!: (response: Response) => void;
  let started!: () => void;
  const didStart = new Promise<void>((resolve) => {
    started = resolve;
  });
  const { cache } = createTestCache(() => {
    started();
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  const scope = { snapshotScope: "session", collectionId: "collection" };
  const pending = cache.load(scope, "en");
  await didStart;
  const saved: FacilityResponse = {
    facilities: [
      {
        id: 600,
        name: "Updated",
        locationType: "station",
        typeId: 1,
        systemId: 300,
        sizeId: 0,
        systemCostIndices: {},
        activities: emptyActivitiesRequest,
        buildTypeGroups: {},
        services: [],
        rigTypeIds: [],
        settingsLastModified: "saved",
      },
    ],
  };
  await cache.publish(scope, "en", saved);
  release(Response.json({ facilities: [] }));
  assert.deepEqual(await pending, saved);
  assert.deepEqual(await cache.load(scope, "en"), saved);
});

void test("publication cannot be undone by an older translation already being persisted", async () => {
  let release!: () => void;
  let saving!: () => void;
  const saveStarted = new Promise<void>((resolve) => {
    saving = resolve;
  });
  const oldSave = new Promise<void>((resolve) => {
    release = resolve;
  });
  let shouldPause = true;
  const { cache, fetches } = createTestCache(
    undefined,
    async (key) => {
      if (key.includes('"de"') && shouldPause) {
        shouldPause = false;
        saving();
        await oldSave;
      }
    },
  );
  const scope = { snapshotScope: "session", collectionId: "collection" };
  const pending = cache.load(scope, "de");
  await saveStarted;
  const publishing = cache.publish(scope, "en", { facilities: [] });
  release();
  await publishing;
  await pending;
  assert.equal(fetches(), 2);
  await cache.load(scope, "de");
  assert.equal(fetches(), 2);
});

void test("discarding a failed save response prevents reuse of previous language records", async () => {
  const { cache, fetches } = createTestCache();
  const scope = { snapshotScope: "session", collectionId: "collection" };
  await cache.load(scope, "en");
  await cache.load(scope, "de");
  await cache.discard(scope);
  await cache.load(scope, "en");
  await cache.load(scope, "de");
  assert.equal(fetches(), 4);
});
