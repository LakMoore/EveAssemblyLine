import assert from "node:assert/strict";
import test from "node:test";
import { evaluateMarketEligibility } from "./marketEligibility";
import {
  buildBuyPolicySchema,
  marketLiquiditySchema,
  marketEligibilityResultSchema,
  type MarketLiquidity,
} from "./valuationSnapshot";

const now = new Date("2026-11-08T12:00:00.000Z");
const source = {
  fetchedAt: "2026-11-08T11:00:00.000Z",
  expiresAt: "2026-11-08T13:00:00.000Z",
  status: "cached" as const,
};

/** Supplies a fresh public-market snapshot with two ask levels and seven-day volume. */
function liquidity(overrides: Partial<MarketLiquidity> = {}): MarketLiquidity {
  return {
    version: 1,
    typeId: 34,
    regionId: 10000002,
    sell: {
      scope: "regional",
      levels: [
        { price: 10, quantity: 4 },
        { price: 20, quantity: 5 },
      ],
      source,
    },
    buy: { price: 8, scope: "regional", source },
    history: {
      averageDailyVolume: 7,
      daysWithData: 7,
      windowDays: 7,
      scope: "regional_proxy",
      source,
    },
    ...overrides,
  };
}

void test("prices the requested quantity across ascending sell levels", () => {
  const result = evaluateMarketEligibility(7, liquidity(), "sell", now);
  assert.equal(result.sellEligible, true);
  assert.equal(result.sellDepthQuantity, 9);
  assert.equal(result.effectivePriceMode, "sell");
  assert.equal(result.effectiveUnitPrice, 100 / 7);
  assert.equal(result.acquisitionValue, 100);
  assert.equal(marketEligibilityResultSchema.safeParse(result).success, true);
});

void test("accepts exact sell-depth and daily-volume equality", () => {
  const snapshot = liquidity({
    sell: {
      scope: "station",
      levels: [{ price: 12, quantity: 5 }],
      source,
    },
    history: {
      averageDailyVolume: 5,
      daysWithData: 7,
      windowDays: 7,
      scope: "regional_proxy",
      source,
    },
  });
  assert.equal(evaluateMarketEligibility(5, snapshot, "sell", now).sellEligible, true);
  assert.equal(evaluateMarketEligibility(5, snapshot, "buy", now).buyEligible, true);
});

void test("Split uses the midpoint of quantity-aware Sell and applicable Buy prices", () => {
  const result = evaluateMarketEligibility(7, liquidity(), "split", now);
  assert.equal(result.effectivePriceMode, "split");
  assert.equal(result.effectiveUnitPrice, (100 / 7 + 8) / 2);
  assert.equal(result.acquisitionValue, ((100 / 7 + 8) / 2) * 7);
  assert.equal(result.fallbackReason, null);
});

void test("strict Sell and Buy modes do not substitute the other market side", () => {
  const sellSnapshot = liquidity({
    sell: { scope: "regional", levels: [{ price: 10, quantity: 6 }], source },
    history: {
      averageDailyVolume: 7,
      daysWithData: 7,
      windowDays: 7,
      scope: "regional_proxy",
      source,
    },
  });
  const buySnapshot = liquidity({
    history: {
      averageDailyVolume: 6,
      daysWithData: 7,
      windowDays: 7,
      scope: "regional_proxy",
      source,
    },
  });
  const sell = evaluateMarketEligibility(7, sellSnapshot, "sell", now);
  const buy = evaluateMarketEligibility(7, buySnapshot, "buy", now);
  assert.equal(sell.buyEligible, true);
  assert.equal(sell.effectivePriceMode, null);
  assert.equal(sell.fallbackReason, "sell_depth_insufficient");
  assert.equal(buy.sellEligible, true);
  assert.equal(buy.buyEligible, false);
  assert.equal(buy.effectivePriceMode, null);
  assert.equal(buy.fallbackReason, "buy_volume_insufficient");
});

void test("Split falls back to the one eligible side and reports the reason", () => {
  const sellOnly = liquidity({
    history: {
      averageDailyVolume: 6,
      daysWithData: 7,
      windowDays: 7,
      scope: "regional_proxy",
      source,
    },
  });
  const buyOnly = liquidity({
    sell: { scope: "regional", levels: [{ price: 10, quantity: 6 }], source },
  });
  assert.equal(
    evaluateMarketEligibility(7, sellOnly, "split", now).fallbackReason,
    "split_buy_fallback",
  );
  const buyFallback = evaluateMarketEligibility(7, buyOnly, "split", now);
  assert.equal(buyFallback.effectivePriceMode, "buy");
  assert.equal(buyFallback.fallbackReason, "split_sell_fallback");
});

void test("rejects unusable sources without treating refresh errors as missing markets", () => {
  const snapshot = liquidity({
    sell: {
      scope: "regional",
      levels: [{ price: 10, quantity: 100 }],
      source: {
        ...source,
        status: "error",
      },
    },
  });
  const result = evaluateMarketEligibility(5, snapshot, "sell", now);
  assert.equal(result.sellEligible, false);
  assert.equal(result.sellDepthQuantity, null);
  assert.equal(result.fallbackReason, "sell_data_unavailable");
  assert.ok(result.dataWarnings.includes("sell_source_unusable"));
});

void test("requires at least one observed history day for Buy eligibility", () => {
  const snapshot = liquidity({
    history: {
      averageDailyVolume: 100,
      daysWithData: 0,
      windowDays: 7,
      scope: "regional_proxy",
      source,
    },
  });
  const result = evaluateMarketEligibility(5, snapshot, "buy", now);
  assert.equal(result.buyEligible, false);
  assert.equal(result.fallbackReason, "buy_history_unavailable");
  assert.ok(result.dataWarnings.includes("history_missing"));
});

void test("zero acquisition quantity produces no market decision", () => {
  const result = evaluateMarketEligibility(0, liquidity(), "split", now);
  assert.equal(result.fallbackReason, "quantity_zero");
  assert.equal(result.effectiveUnitPrice, null);
  assert.equal(result.acquisitionValue, null);
  assert.deepEqual(result.dataWarnings, []);
});

void test("validates versioned policy defaults and independent market-source metadata", () => {
  assert.deepEqual(
    buildBuyPolicySchema.parse({ version: 1 }),
    {
      version: 1,
      requestedPriceMode: "sell",
      minimumSavingPercent: 0,
      minimumSavingIsk: 0,
    },
  );
  assert.equal(marketLiquiditySchema.safeParse(liquidity()).success, true);
  assert.equal(
    marketLiquiditySchema.safeParse({
      ...liquidity(),
      history: { ...liquidity().history, scope: "station" },
    }).success,
    false,
  );
});
