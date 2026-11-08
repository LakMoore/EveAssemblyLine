import { z } from "zod";

const typeId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const locationId = z
  .number()
  .int()
  .refine((value) => value !== 0);
const money = z.number().min(0).max(1e18);
const rate = z.number().min(0).max(1);
const numericKey = z.string().regex(/^\d+$/);
const activity = z.enum(["manufacturing", "reaction", "copying", "invention", "reprocessing"]);
const positiveQuantity = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Public data provenance; a failed refresh may retain an explicitly stale last-good value. */
export const valuationSourceSchema = z.object({
  fetchedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  status: z.enum(["fresh", "cached", "stale", "rate_limited", "error"]),
});

/** Explicit quote scope: regional extrema or sells at a station and buys covering that station. */
export const valuationMarketSchema = z
  .object({
    regionId: typeId,
    stationId: typeId.optional(),
    systemId: typeId.optional(),
  })
  .refine(
    (value) => (value.stationId === undefined) === (value.systemId === undefined),
    {
      message: "A hub quote requires both stationId and systemId.",
    },
  );

/** User-observed service rates; all values are fractions, never display percentages. */
export const valuationFacilitySchema = z.object({
  locationId,
  systemId: typeId,
  locationType: z.enum(["station", "structure"]),
  typeId: typeId.optional(),
  rigTypeIds: z.array(typeId).max(3).default([]),
  securityStatus: z.number().min(-1).max(1).optional(),
  taxRates: z.partialRecord(activity, rate),
  manufacturingCapitalTaxRate: rate.optional(),
  manufacturingSupercapitalTaxRate: rate.optional(),
  reactionTaxRates: z
    .object({ biochemical: rate.optional(), composite: rate.optional(), hybrid: rate.optional() })
    .optional(),
  costMultipliers: z.partialRecord(activity, z.number().min(0).max(10)),
  settingsLastModified: z.string().max(100).optional(),
});

/** Compact unit quote; null means that no usable side was observed, not a zero-valued item. */
export const valuationQuoteSchema = valuationSourceSchema.extend({
  typeId,
  regionId: typeId,
  minSell: money.nullable(),
  maxBuy: money.nullable(),
});

/** Quantity-aware market evidence kept separate by source and freshness. */
export const marketLiquiditySchema = z.object({
  version: z.literal(1),
  typeId,
  regionId: typeId,
  sell: z.object({
    scope: z.enum(["regional", "station"]),
    levels: z
      .array(z.object({ price: z.number().positive().max(1e18), quantity: positiveQuantity }))
      .max(1000),
    source: valuationSourceSchema,
  }),
  buy: z.object({
    price: money.nullable(),
    scope: z.enum(["regional", "hub_applicable"]),
    source: valuationSourceSchema,
  }),
  history: z.object({
    averageDailyVolume: z.number().nonnegative().nullable(),
    daysWithData: z.number().int().min(0).max(7),
    windowDays: z.literal(7),
    scope: z.literal("regional_proxy"),
    source: valuationSourceSchema,
  }),
});

/** Automatic market-price preference and the minimum savings required to switch from building. */
export const buildBuyPolicySchema = z.object({
  version: z.literal(1),
  requestedPriceMode: z.enum(["sell", "buy", "split"]).default("sell"),
  minimumSavingPercent: rate.default(0),
  minimumSavingIsk: money.default(0),
});

/** Explainable result of resolving the selected mode against a quantity-aware market snapshot. */
export const marketEligibilityResultSchema = z.object({
  quantity: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  requestedPriceMode: z.enum(["sell", "buy", "split"]),
  sellEligible: z.boolean(),
  buyEligible: z.boolean(),
  effectivePriceMode: z.enum(["sell", "buy", "split"]).nullable(),
  effectiveUnitPrice: money.nullable(),
  acquisitionValue: money.nullable(),
  sellDepthQuantity: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  averageDailyVolume: z.number().nonnegative().nullable(),
  fallbackReason: z
    .enum([
      "quantity_zero",
      "sell_data_unavailable",
      "sell_depth_insufficient",
      "buy_data_unavailable",
      "buy_history_unavailable",
      "buy_volume_insufficient",
      "split_sell_fallback",
      "split_buy_fallback",
      "market_ineligible",
    ])
    .nullable(),
  dataWarnings: z.array(
    z.enum([
      "sell_source_unusable",
      "sell_depth_insufficient",
      "buy_source_unusable",
      "buy_quote_missing",
      "history_source_unusable",
      "history_missing",
      "buy_volume_insufficient",
      "regional_volume_proxy",
    ]),
  ),
});

/** Replayable decision record shape, populated by the opportunity selector in a later phase. */
export const buildBuyDecisionSchema = z.object({
  version: z.literal(1),
  decisionId: z.string().min(1).max(200),
  typeId,
  quantity: positiveQuantity,
  action: z.enum(["use_owned", "build", "buy_opportunity", "buy_only", "blocked"]),
  reason: z.enum([
    "eligible_savings",
    "below_threshold",
    "market_ineligible",
    "incomplete_build_cost",
    "forced_build",
    "forced_buy",
    "owned_supply",
    "blueprint_unavailable",
    "unresolved_requirement",
  ]),
  policy: buildBuyPolicySchema,
  market: marketEligibilityResultSchema,
  buildCost: money.nullable(),
  buyCost: money.nullable(),
  savings: money.nullable(),
  savingPercent: rate.nullable(),
});

/** Immutable, replayable financial inputs embedded in a simulator request. */
export const valuationSnapshotSchema = z.object({
  version: z.literal(2),
  capturedAt: z.iso.datetime(),
  market: valuationMarketSchema,
  cloneState: z.enum(["omega", "alpha", "unknown"]),
  characterCloneStates: z.record(numericKey, z.enum(["omega", "alpha", "unknown"])).default({}),
  prices: z
    .record(numericKey, money.nullable())
    .refine((value) => Object.keys(value).length <= 20000),
  systems: z
    .record(numericKey, z.record(z.string().max(100), rate))
    .refine((value) => Object.keys(value).length <= 500),
  priceSource: valuationSourceSchema,
  indexSource: valuationSourceSchema,
  facilities: z.array(valuationFacilitySchema).max(500),
  quotes: z.array(valuationQuoteSchema).max(10000),
  liquidity: z
    .array(marketLiquiditySchema)
    .max(1000)
    .refine((value) => new Set(value.map((entry) => entry.typeId)).size === value.length),
});

/** Validated financial input snapshot, shared by browser, refresh route and deterministic core. */
export type ValuationSnapshot = z.infer<typeof valuationSnapshotSchema>;
/** Validated facility service rates and activity-specific cost modifiers. */
export type ValuationFacility = z.infer<typeof valuationFacilitySchema>;
/** One normalized item quote with source freshness. */
export type ValuationQuote = z.infer<typeof valuationQuoteSchema>;
/** Validated sell depth, applicable buy quote and regional trade-volume evidence. */
export type MarketLiquidity = z.infer<typeof marketLiquiditySchema>;
/** User-selected market comparison and savings thresholds. */
export type BuildBuyPolicy = z.infer<typeof buildBuyPolicySchema>;
/** Stable, replayable build/buy decision projection. */
export type BuildBuyDecision = z.infer<typeof buildBuyDecisionSchema>;
/** Result of applying one requested pricing mode to a quantity and market snapshot. */
export type MarketEligibilityResult = z.infer<typeof marketEligibilityResultSchema>;
/** A selected hub or regional market. */
export type ValuationMarket = z.infer<typeof valuationMarketSchema>;

/** Planner financial choices participate in request identity independently of live source data. */
export const valuationSettingsSchema = z.object({
  market: valuationMarketSchema,
  cloneState: z.enum(["omega", "alpha", "unknown"]),
  facilities: z.array(valuationFacilitySchema).max(500),
});

/** Financial choices supplied by the planner. */
export type ValuationSettings = z.infer<typeof valuationSettingsSchema>;

/** Bounded refresh request; private structure books are intentionally not public quote scopes. */
export const valuationRefreshSchema = z.object({
  typeIds: z.array(typeId).max(1000),
  liquidityQuantities: z
    .array(z.object({ typeId, quantity: positiveQuantity }))
    .max(1000)
    .refine((value) => new Set(value.map((entry) => entry.typeId)).size === value.length),
  blueprints: z
    .array(z.object({ typeId, activity: z.enum(["manufacturing", "reaction"]) }))
    .max(1000),
  facilities: z.array(valuationFacilitySchema).max(500),
  market: valuationMarketSchema,
  cloneState: z.enum(["omega", "alpha", "unknown"]),
});
