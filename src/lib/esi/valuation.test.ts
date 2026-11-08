import assert from "node:assert/strict";
import test from "node:test";
import { reduceValuationOrders, resolveValuationFacilities } from "./valuation";
import type { ValuationQuote } from "@/lib/planning/simulator/valuationSnapshot";

const source = {
  fetchedAt: "2026-11-05T00:00:00.000Z",
  expiresAt: "2026-11-05T01:00:00.000Z",
  status: "fresh" as const,
};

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
