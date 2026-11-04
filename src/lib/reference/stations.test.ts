import assert from "node:assert/strict";
import test from "node:test";
import type { ClientEndpointRecord } from "@/lib/client/refreshCache";
import { createStationCatalogueLoader, type StationLocation } from "./stations";

const catalogue: StationLocation[] = [
  {
    locationId: 60_003_760,
    systemId: 30_000_142,
    systemName: "Jita",
    name: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
    kind: "station",
    baseYield: 50,
    baseManufacturingMe: 0,
  },
];

void test("shares one catalogue request and reuses resolved data for every caller", async () => {
  let fetchCount = 0;
  let saveCount = 0;
  let release!: (response: Response) => void;
  const responsePromise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const load = createStationCatalogueLoader({
    read: () => Promise.resolve(null),
    save: () => {
      saveCount++;
      return Promise.resolve();
    },
    fetch: () => {
      fetchCount++;
      return responsePromise;
    },
  });

  const first = load("en");
  const second = load("en");
  assert.strictEqual(first, second);
  release(Response.json({ items: catalogue }, { headers: { ETag: '"sde-version"' } }));
  assert.deepEqual(await first, catalogue);
  assert.deepEqual(await load("en"), catalogue);
  assert.equal(fetchCount, 1);
  assert.equal(saveCount, 1);
});

void test("sends the saved ETag and reuses the local catalogue after a 304", async () => {
  const cachedRecord: ClientEndpointRecord<{ items: StationLocation[] }> = {
    key: "station-catalogue:en",
    url: "/api/reference/stations?catalogue=true&language=en",
    data: { items: catalogue },
    etag: '"sde-version"',
    returnedAt: "old",
    refreshAt: null,
  };
  let requestHeaders: Headers | undefined;
  let saved = false;
  const load = createStationCatalogueLoader({
    read: <Value>() => Promise.resolve(cachedRecord as ClientEndpointRecord<Value>),
    save: () => {
      saved = true;
      return Promise.resolve();
    },
    fetch: (_input, init) => {
      requestHeaders = new Headers(init?.headers);
      return Promise.resolve(new Response(null, { status: 304 }));
    },
  });

  assert.deepEqual(await load("en"), catalogue);
  assert.equal(requestHeaders?.get("if-none-match"), '"sde-version"');
  assert.equal(saved, false);
});

void test("uses a validated local catalogue when revalidation is unavailable", async () => {
  const cachedRecord: ClientEndpointRecord<{ items: StationLocation[] }> = {
    key: "station-catalogue:en",
    url: "/api/reference/stations?catalogue=true&language=en",
    data: { items: catalogue },
    returnedAt: "old",
    refreshAt: null,
  };
  const load = createStationCatalogueLoader({
    read: <Value>() => Promise.resolve(cachedRecord as ClientEndpointRecord<Value>),
    save: () => Promise.resolve(),
    fetch: () => Promise.reject(new Error("Offline")),
  });

  assert.deepEqual(await load("en"), catalogue);
});
