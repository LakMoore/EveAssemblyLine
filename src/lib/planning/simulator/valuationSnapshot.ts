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

/** Immutable, replayable financial inputs embedded in a simulator request. */
export const valuationSnapshotSchema = z.object({
  version: z.literal(1),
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
});

/** Validated financial input snapshot, shared by browser, refresh route and deterministic core. */
export type ValuationSnapshot = z.infer<typeof valuationSnapshotSchema>;
/** Validated facility service rates and activity-specific cost modifiers. */
export type ValuationFacility = z.infer<typeof valuationFacilitySchema>;
/** One normalized item quote with source freshness. */
export type ValuationQuote = z.infer<typeof valuationQuoteSchema>;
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
  blueprints: z
    .array(z.object({ typeId, activity: z.enum(["manufacturing", "reaction"]) }))
    .max(1000),
  facilities: z.array(valuationFacilitySchema).max(500),
  market: valuationMarketSchema,
  cloneState: z.enum(["omega", "alpha", "unknown"]),
});
