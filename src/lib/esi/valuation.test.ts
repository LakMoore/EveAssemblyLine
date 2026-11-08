import assert from "node:assert/strict";
import test, { after } from "node:test";
import { reduceValuationOrders, refreshValuation, resolveValuationFacilities } from "./valuation";
import type { ValuationQuote } from "@/lib/planning/simulator/valuationSnapshot";
import { clearEsiRequestLogTimer } from "./logger";

const source = {
  fetchedAt: "2026-11-05T00:00:00.000Z",
  expiresAt: "2026-11-05T01:00:00.000Z",
  status: "fresh" as const,
};

after(() => {
  clearEsiRequestLogTimer();
});

void test("reduces extrema without counting empty or zero-priced orders", async () => {
  const quotes = new Map<number, ValuationQuote>();
  const base = {
    type_id: 34,
    volume_remain: 10,
    location_id: 60003760,
    system_id: 30000142,
    range: "station",
  };
  await reduceValuationOrders(
    [
      { ...base, price: 5, is_buy_order: false },
      { ...base, price: 4, is_buy_order: false },
      { ...base, price: 0, is_buy_order: false },
      { ...base, price: 100, is_buy_order: true, volume_remain: 0 },
      { ...base, price: 3, is_buy_order: true },
    ],
    { regionId: 10000002 },
    quotes,
    source,
  );
  assert.equal(quotes.get(34)?.minSell, 4);
  assert.equal(quotes.get(34)?.maxBuy, 3);
});

void test("aggregates active sell depth by price and applies station sell scope", async () => {
  const quotes = new Map<number, ValuationQuote>();
  const sellDepths = new Map<number, { levels: Map<number, number>; maxHeap: number[] }>();
  const base = {
    type_id: 34,
    location_id: 60003760,
    system_id: 30000142,
    range: "station",
    is_buy_order: false,
  };
  await reduceValuationOrders(
    [
      { ...base, price: 20, volume_remain: 5 },
      { ...base, price: 10, volume_remain: 4 },
      { ...base, price: 10, volume_remain: 3 },
      { ...base, price: 1, volume_remain: 100, location_id: 60004462 },
      { ...base, price: 0, volume_remain: 100 },
      { ...base, price: 2, volume_remain: 0 },
    ],
    { regionId: 10000002, stationId: 60003760, systemId: 30000142 },
    quotes,
    source,
    sellDepths,
  );
  assert.deepEqual(
    [...(sellDepths.get(34)?.levels ?? new Map())].sort(([left], [right]) => left - right),
    [
      [10, 7],
      [20, 5],
    ],
  );
});

void test("retains the cheapest ask tiers when later orders are lower priced", async () => {
  const quotes = new Map<number, ValuationQuote>();
  const sellDepths = new Map<number, { levels: Map<number, number>; maxHeap: number[] }>();
  const orders = Array.from(
    { length: 1001 },
    (_, index) => ({
      type_id: 34,
      price: 1001 - index,
      volume_remain: 1,
      is_buy_order: false,
      location_id: 60003760,
      system_id: 30000142,
      range: "station",
    }),
  );
  await reduceValuationOrders(orders, { regionId: 10000002 }, quotes, source, sellDepths);
  const depth = sellDepths.get(34);
  assert.ok(depth);
  assert.equal(depth.levels.size, 1000);
  assert.equal(depth.levels.get(1), 1);
  assert.equal(depth.levels.has(1001), false);
});

void test("refreshes quantity-aware hub liquidity and regional history independently", async (context) => {
  const typeId = 1_000_000_000 + (Date.now() % 1_000_000);
  const failedHistoryTypeId = typeId + 1;
  const failedOrderTypeId = typeId + 2;
  const market = { regionId: 10000002, stationId: 60003760, systemId: 30000142 };
  const now = new Date();
  const expiry = new Date(now.getTime() + 300_000);
  const requestedUrls: URL[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    (input: RequestInfo | URL) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      requestedUrls.push(url);
      let data: unknown = [];
      let headers: Record<string, string> = {
        date: now.toUTCString(),
        expires: expiry.toUTCString(),
        "cache-control": "max-age=300",
      };
      if (url.pathname.endsWith("/orders/")) {
        const requestedTypeId = Number(url.searchParams.get("type_id"));
        if (requestedTypeId === failedOrderTypeId) {
          return Promise.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
        }
        data = [
          {
            type_id: requestedTypeId,
            price: 12,
            volume_remain: 3,
            is_buy_order: false,
            location_id: market.stationId,
            system_id: market.systemId,
            range: "station",
          },
          {
            type_id: requestedTypeId,
            price: 10,
            volume_remain: 5,
            is_buy_order: false,
            location_id: market.stationId,
            system_id: market.systemId,
            range: "station",
          },
          {
            type_id: requestedTypeId,
            price: 1,
            volume_remain: 100,
            is_buy_order: false,
            location_id: 60004462,
            system_id: 30000144,
            range: "station",
          },
          {
            type_id: requestedTypeId,
            price: 8,
            volume_remain: 10,
            is_buy_order: true,
            location_id: market.stationId,
            system_id: market.systemId,
            range: "station",
          },
          {
            type_id: requestedTypeId,
            price: 9,
            volume_remain: 10,
            is_buy_order: true,
            location_id: 60004462,
            system_id: 30000144,
            range: "region",
          },
          {
            type_id: requestedTypeId,
            price: 100,
            volume_remain: 10,
            is_buy_order: true,
            location_id: 60004462,
            system_id: 30000144,
            range: "station",
          },
        ];
        headers = { ...headers, "x-pages": "1" };
      }
      else if (url.pathname.endsWith("/history/")) {
        if (Number(url.searchParams.get("type_id")) === failedHistoryTypeId) {
          return Promise.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
        }
        data = [{ date: now.toISOString().slice(0, 10), average: 11, volume: 70 }];
      }
      return Promise.resolve(Response.json(data, { headers }));
    },
  );

  const snapshot = await refreshValuation({
    typeIds: [typeId, failedHistoryTypeId, failedOrderTypeId],
    liquidityQuantities: [typeId, failedHistoryTypeId, failedOrderTypeId].map((id) => ({
      typeId: id,
      quantity: 8,
    })),
    blueprints: [],
    facilities: [],
    market,
    cloneState: "omega",
  });
  const liquidityByType = new Map(snapshot.liquidity.map((entry) => [entry.typeId, entry]));
  const liquidity = liquidityByType.get(typeId);
  const failedHistory = liquidityByType.get(failedHistoryTypeId);
  const failedOrders = liquidityByType.get(failedOrderTypeId);
  assert.ok(liquidity);
  assert.ok(failedHistory);
  assert.ok(failedOrders);
  assert.equal(snapshot.version, 2);
  assert.deepEqual(
    liquidity.sell.levels,
    [
      { price: 10, quantity: 5 },
      { price: 12, quantity: 3 },
    ],
  );
  assert.equal(liquidity.sell.scope, "station");
  assert.equal(liquidity.buy.price, 9);
  assert.equal(liquidity.buy.scope, "hub_applicable");
  assert.equal(liquidity.history.averageDailyVolume, 10);
  assert.equal(liquidity.history.daysWithData, 1);
  assert.equal(liquidity.sell.source.status, "fresh");
  assert.equal(liquidity.history.source.status, "fresh");
  assert.equal(failedHistory.sell.source.status, "fresh");
  assert.equal(failedHistory.history.source.status, "error");
  assert.equal(failedHistory.history.averageDailyVolume, null);
  assert.equal(failedOrders.sell.source.status, "error");
  assert.equal(failedOrders.history.source.status, "fresh");
  assert.ok(requestedUrls.some((url) => url.pathname.endsWith("/history/")));
});

void test("hub quotes exclude remote station orders but include regional and same-system buys", async () => {
  const quotes = new Map<number, ValuationQuote>();
  const base = {
    type_id: 34,
    volume_remain: 10,
    location_id: 999,
    system_id: 30000142,
    range: "station",
  };
  await reduceValuationOrders(
    [
      { ...base, price: 1, is_buy_order: false },
      { ...base, price: 100, is_buy_order: true },
      { ...base, price: 3, is_buy_order: true, range: "solarsystem" },
      { ...base, price: 4, is_buy_order: true, range: "region", system_id: 30000144 },
      { ...base, price: 5, is_buy_order: false, location_id: 60003760 },
    ],
    { regionId: 10000002, stationId: 60003760, systemId: 30000142 },
    quotes,
    source,
  );
  assert.equal(quotes.get(34)?.minSell, 5);
  assert.equal(quotes.get(34)?.maxBuy, 4);
});

void test("uses the SDE cost attribute rather than the swapped legacy time field", async () => {
  const facilities = await resolveValuationFacilities([
    {
      locationId: -1,
      systemId: 30000142,
      locationType: "structure",
      typeId: 35825,
      rigTypeIds: [],
      taxRates: {},
      costMultipliers: {},
    },
    {
      locationId: 60003760,
      systemId: 30000142,
      locationType: "station",
      rigTypeIds: [],
      taxRates: {},
      costMultipliers: {},
    },
  ]);
  assert.equal(facilities[0].costMultipliers.manufacturing, 0.97);
  assert.equal(facilities[0].costMultipliers.copying, 0.97);
  assert.equal(facilities[0].costMultipliers.reaction, 1);
  assert.equal(facilities[1].costMultipliers.manufacturing, 1);
});
