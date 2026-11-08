import type { MarketEligibilityResult, MarketLiquidity } from "./valuationSnapshot";

type PriceMode = "sell" | "buy" | "split";

/** Resolves market eligibility and a quantity-aware indicative acquisition value. */
export function evaluateMarketEligibility(
  quantity: number,
  liquidity: MarketLiquidity,
  requestedPriceMode: PriceMode,
  now = new Date(),
): MarketEligibilityResult {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new RangeError("Market eligibility quantity must be a non-negative safe integer.");
  }
  if (quantity === 0) {
    return {
      quantity,
      requestedPriceMode,
      sellEligible: false,
      buyEligible: false,
      effectivePriceMode: null,
      effectiveUnitPrice: null,
      acquisitionValue: null,
      sellDepthQuantity: null,
      averageDailyVolume: null,
      fallbackReason: "quantity_zero",
      dataWarnings: [],
    };
  }

  const dataWarnings: MarketEligibilityResult["dataWarnings"] = ["regional_volume_proxy"];
  const sellSourceUsable = isUsableSource(liquidity.sell.source, now);
  const buySourceUsable = isUsableSource(liquidity.buy.source, now);
  const historySourceUsable = isUsableSource(liquidity.history.source, now);
  if (!sellSourceUsable) dataWarnings.push("sell_source_unusable");
  if (!buySourceUsable) dataWarnings.push("buy_source_unusable");
  if (!historySourceUsable) dataWarnings.push("history_source_unusable");

  const sellDepthQuantity = sellSourceUsable
    ? Math.min(
        Number.MAX_SAFE_INTEGER,
        liquidity.sell.levels.reduce((total, level) => total + level.quantity, 0),
      )
    : null;
  const averageDailyVolume =
    historySourceUsable && liquidity.history.daysWithData > 0
      ? liquidity.history.averageDailyVolume
      : null;
  const sellEligible = sellDepthQuantity !== null && sellDepthQuantity >= quantity;
  if (sellSourceUsable && !sellEligible) dataWarnings.push("sell_depth_insufficient");

  const hasBuyQuote = buySourceUsable && liquidity.buy.price !== null && liquidity.buy.price > 0;
  if (buySourceUsable && !hasBuyQuote) dataWarnings.push("buy_quote_missing");
  if (historySourceUsable && averageDailyVolume === null) dataWarnings.push("history_missing");
  const buyEligible = hasBuyQuote && averageDailyVolume !== null && averageDailyVolume >= quantity;
  if (hasBuyQuote && averageDailyVolume !== null && averageDailyVolume < quantity) {
    dataWarnings.push("buy_volume_insufficient");
  }

  const sellUnitPrice = sellEligible
    ? calculateSellUnitPrice(quantity, liquidity.sell.levels)
    : null;
  const buyUnitPrice = buyEligible ? liquidity.buy.price : null;
  const sellFailure = !sellSourceUsable ? "sell_data_unavailable" : "sell_depth_insufficient";
  const buyFailure =
    !buySourceUsable || !hasBuyQuote
      ? "buy_data_unavailable"
      : !historySourceUsable || averageDailyVolume === null
        ? "buy_history_unavailable"
        : "buy_volume_insufficient";

  let effectivePriceMode: PriceMode | null = null;
  let effectiveUnitPrice: number | null = null;
  let fallbackReason: MarketEligibilityResult["fallbackReason"] = null;
  if (requestedPriceMode === "sell") {
    if (sellEligible) {
      effectivePriceMode = "sell";
      effectiveUnitPrice = sellUnitPrice;
    }
    else fallbackReason = sellFailure;
  }
  else if (requestedPriceMode === "buy") {
    if (buyEligible) {
      effectivePriceMode = "buy";
      effectiveUnitPrice = buyUnitPrice;
    }
    else fallbackReason = buyFailure;
  }
  else if (sellEligible && buyEligible) {
    effectivePriceMode = "split";
    effectiveUnitPrice = ((sellUnitPrice ?? 0) + (buyUnitPrice ?? 0)) / 2;
  }
  else if (sellEligible) {
    effectivePriceMode = "sell";
    effectiveUnitPrice = sellUnitPrice;
    fallbackReason = "split_buy_fallback";
  }
  else if (buyEligible) {
    effectivePriceMode = "buy";
    effectiveUnitPrice = buyUnitPrice;
    fallbackReason = "split_sell_fallback";
  }
  else fallbackReason = "market_ineligible";

  const acquisitionValue = effectiveUnitPrice === null ? null : effectiveUnitPrice * quantity;
  return {
    quantity,
    requestedPriceMode,
    sellEligible,
    buyEligible,
    effectivePriceMode,
    effectiveUnitPrice,
    acquisitionValue: Number.isFinite(acquisitionValue) ? acquisitionValue : null,
    sellDepthQuantity,
    averageDailyVolume,
    fallbackReason,
    dataWarnings,
  };
}

/** Returns the weighted unit cost for the cheapest ask depth covering the requested quantity. */
function calculateSellUnitPrice(
  quantity: number,
  levels: MarketLiquidity["sell"]["levels"],
): number {
  let remaining = quantity;
  let total = 0;
  for (const level of [...levels].sort((left, right) => left.price - right.price)) {
    const purchased = Math.min(remaining, level.quantity);
    total += purchased * level.price;
    remaining -= purchased;
    if (remaining === 0) break;
  }
  return total / quantity;
}

/** Only a fresh or unexpired cached source can support an automatic market switch. */
function isUsableSource(source: MarketLiquidity["sell"]["source"], now: Date): boolean {
  return (
    (source.status === "fresh" || source.status === "cached")
    && Number.isFinite(Date.parse(source.expiresAt))
    && Date.parse(source.expiresAt) > now.getTime()
  );
}
