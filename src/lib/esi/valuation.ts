import { z } from "zod";
import { requestCachedEsi } from "./client";
import { getSevenDayMarketMetrics } from "./marketHistory";
import { getSystemJumpDistance } from "./routes";
import { globalPlexMarket } from "@/lib/reference/marketHubs";
import { getBlueprints, getDogmaEffects, getTypeDogma } from "@/lib/sde/loader";
import type {
  valuationRefreshSchema,
  MarketLiquidity,
  ValuationFacility,
  ValuationMarket,
  ValuationQuote,
  ValuationSnapshot,
} from "@/lib/planning/simulator/valuationSnapshot";

const priceSchema = z.array(
  z.object({
    type_id: z.number().int().positive(),
    adjusted_price: z.number().nonnegative().optional(),
  }),
);
const indexSchema = z.array(
  z.object({
    solar_system_id: z.number().int().positive(),
    cost_indices: z.array(z.object({ activity: z.string(), cost_index: z.number().min(0).max(1) })),
  }),
);
const orderSchema = z.array(
  z.object({
    type_id: z.number().int().positive(),
    price: z.number().nonnegative(),
    volume_remain: z.number().int().nonnegative(),
    is_buy_order: z.boolean(),
    location_id: z.number().int().positive(),
    system_id: z.number().int().positive(),
    range: z.string(),
  }),
);

/** Global normalized snapshots are small and shared, never rebuilt per simulated job. */
interface CostData {
  prices: Map<number, number>;
  systems: Map<number, Record<string, number>>;
  priceSource: ValuationSnapshot["priceSource"];
  indexSource: ValuationSnapshot["indexSource"];
}

/** Bounded per-market cache containing extrema only, never complete order books. */
interface QuoteBook {
  market: ValuationMarket;
  quotes: Map<number, ValuationQuote>;
  sellDepths: Map<
    number,
    { levels: MarketLiquidity["sell"]["levels"]; source: ValuationSnapshot["priceSource"] }
  >;
  completeSource?: ValuationSnapshot["priceSource"];
}

/** Bounded max-heap and aggregated price levels for one type's cheapest asks. */
interface SellDepthAccumulator {
  levels: Map<number, number>;
  maxHeap: number[];
}

let costData: CostData | undefined;
let pendingCostData: Promise<CostData> | undefined;
const books = new Map<string, QuoteBook>();
const pendingBooks = new Map<string, Promise<void>>();
const maxMarketScopes = 3;
const maxQuotesPerScope = 20000;
const maxSellPriceLevels = 1000;

/** Extracts source metadata conservatively when upstream cache headers are absent. */
function sourceMetadata(headers: Headers, cached: boolean): ValuationSnapshot["priceSource"] {
  const now = new Date().toISOString();
  const date = Date.parse(headers.get("date") ?? "");
  const expiry = Date.parse(headers.get("expires") ?? "");
  return {
    fetchedAt: Number.isFinite(date) ? new Date(date).toISOString() : now,
    expiresAt: Number.isFinite(expiry) ? new Date(expiry).toISOString() : now,
    status: cached ? "cached" : "fresh",
  };
}

/** Returns whether a complete source is still within its advertised expiry. */
function fresh(source: ValuationSnapshot["priceSource"] | undefined): boolean {
  return source !== undefined && Date.parse(source.expiresAt) > Date.now();
}

/** Reads two shared public sources with single-flight loading and explicit stale fallback. */
async function loadCostData(): Promise<CostData> {
  if (costData && fresh(costData.priceSource) && fresh(costData.indexSource)) return costData;
  if (pendingCostData) return pendingCostData;
  pendingCostData = (async () => {
    const [prices, systems] = await Promise.all([
      requestCachedEsi("/markets/prices/", priceSchema),
      requestCachedEsi("/industry/systems/", indexSchema),
    ]);
    if (!prices.data || !systems.data) {
      throw new Error("Industry price/index snapshot unavailable.");
    }
    costData = {
      prices: new Map(
        prices.data.flatMap((row) =>
          row.adjusted_price === undefined ? [] : [[row.type_id, row.adjusted_price]],
        ),
      ),
      systems: new Map(
        systems.data.map((row) => [
          row.solar_system_id,
          Object.fromEntries(row.cost_indices.map((entry) => [entry.activity, entry.cost_index])),
        ]),
      ),
      priceSource: sourceMetadata(prices.headers, prices.fromCache),
      indexSource: sourceMetadata(systems.headers, systems.fromCache),
    };
    return costData;
  })()
    .catch((error: unknown) => {
      if (!costData) throw error;
      return {
        ...costData,
        priceSource: { ...costData.priceSource, status: "stale" as const },
        indexSource: { ...costData.indexSource, status: "stale" as const },
      };
    })
    .finally(() => {
      pendingCostData = undefined;
    });
  return pendingCostData;
}

/** Reuses a market scope with LRU eviction and an explicit upper bound on retained summaries. */
function quoteBook(market: ValuationMarket): QuoteBook {
  const key = JSON.stringify(market);
  const existing = books.get(key);
  books.delete(key);
  const book = existing ?? {
    market,
    quotes: new Map<number, ValuationQuote>(),
    sellDepths: new Map(),
  };
  books.set(key, book);
  while (books.size > maxMarketScopes) {
    const oldest = books.keys().next().value;
    if (oldest === undefined) break;
    books.delete(oldest);
  }
  return book;
}

/** Reduces active orders in one pass; hub buys must actually cover the selected station. */
export async function reduceValuationOrders(
  orders: z.infer<typeof orderSchema>,
  market: ValuationMarket,
  quotes: Map<number, ValuationQuote>,
  source: ValuationSnapshot["priceSource"],
  sellDepths?: Map<number, SellDepthAccumulator>,
): Promise<void> {
  for (const order of orders) {
    if (order.volume_remain <= 0 || order.price <= 0) continue;
    let quote = quotes.get(order.type_id);
    if (!quote) {
      if (quotes.size >= maxQuotesPerScope) {
        throw new Error("Market summary exceeded its type limit.");
      }
      quote = {
        typeId: order.type_id,
        regionId: market.regionId,
        minSell: null,
        maxBuy: null,
        ...source,
      };
      quotes.set(order.type_id, quote);
    }
    if (!order.is_buy_order) {
      if (market.stationId !== undefined && order.location_id !== market.stationId) continue;
      quote.minSell = quote.minSell === null ? order.price : Math.min(quote.minSell, order.price);
      if (sellDepths) addSellDepth(sellDepths, order.type_id, order.price, order.volume_remain);
      continue;
    }
    if (quote.maxBuy !== null && order.price <= quote.maxBuy) continue;
    if (
      market.stationId !== undefined
      && market.systemId !== undefined
      && order.location_id !== market.stationId
    ) {
      const local = order.system_id === market.systemId && order.range !== "station";
      if (order.range !== "region" && !local) {
        const range = Number(order.range);
        if (!Number.isSafeInteger(range) || range < 1) continue;
        const distance = await getSystemJumpDistance(order.system_id, market.systemId);
        if (distance === null || distance > range) continue;
      }
    }
    quote.maxBuy = order.price;
  }
}

/** Keeps the cheapest bounded set of ask tiers independent of ESI page ordering. */
function addSellDepth(
  sellDepths: Map<number, SellDepthAccumulator>,
  typeId: number,
  price: number,
  quantity: number,
): void {
  let accumulator = sellDepths.get(typeId);
  if (!accumulator) {
    accumulator = { levels: new Map(), maxHeap: [] };
    sellDepths.set(typeId, accumulator);
  }
  const existingQuantity = accumulator.levels.get(price);
  if (existingQuantity !== undefined) {
    accumulator.levels.set(price, Math.min(Number.MAX_SAFE_INTEGER, existingQuantity + quantity));
    return;
  }
  if (accumulator.levels.size < maxSellPriceLevels) {
    accumulator.levels.set(price, quantity);
    insertMaxHeap(accumulator.maxHeap, price);
    return;
  }
  if (price >= accumulator.maxHeap[0]) return;
  accumulator.levels.delete(accumulator.maxHeap[0]);
  accumulator.levels.set(price, quantity);
  replaceMaxHeapRoot(accumulator.maxHeap, price);
}

/** Inserts a price into the max-heap used to evict the most expensive retained ask. */
function insertMaxHeap(heap: number[], price: number): void {
  let index = heap.length;
  heap.push(price);
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (heap[parent] >= price) break;
    heap[index] = heap[parent];
    index = parent;
  }
  heap[index] = price;
}

/** Restores max-heap order after replacing its root with a cheaper retained ask. */
function replaceMaxHeapRoot(heap: number[], price: number): void {
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    const left = index * 2 + 1;
    const right = left + 1;
    const largerChild = right < heap.length && heap[right] > heap[left] ? right : left;
    if (heap[largerChild] <= price) break;
    heap[index] = heap[largerChild];
    index = largerChild;
  }
  heap[index] = price;
}

/** Loads pages with bounded transient memory, publishing only a completely reduced book. */
async function loadOrderSummary(
  book: QuoteBook,
  typeId: number | undefined,
  includeSellDepth: boolean,
): Promise<void> {
  const key = `${JSON.stringify(book.market)}:${typeId ?? "all"}:${includeSellDepth ? "depth" : "quote"}`;
  const existing = pendingBooks.get(key);
  if (existing) return existing;
  const promise = (async () => {
    const queries = `order_type=all${typeId === undefined ? "" : `&type_id=${typeId}`}`;
    const pagePath = (page: number) =>
      `/markets/${book.market.regionId}/orders/?${queries}&page=${page}`;
    const first = await requestCachedEsi(
      pagePath(1),
      orderSchema,
      undefined,
      { signal: AbortSignal.timeout(20000) },
      { skipCacheWrite: true },
    );
    if (!first.data) throw new Error("Market order book unavailable.");
    const pages = Number(first.headers.get("x-pages") ?? 1);
    if (!Number.isSafeInteger(pages) || pages < 1 || pages > 1000) {
      throw new Error("Invalid market page count.");
    }
    const source = sourceMetadata(first.headers, first.fromCache);
    const quotes = new Map<number, ValuationQuote>();
    const sellDepths = includeSellDepth ? new Map<number, SellDepthAccumulator>() : undefined;
    await reduceValuationOrders(first.data, book.market, quotes, source, sellDepths);
    for (let firstPage = 2; firstPage <= pages; firstPage += 4) {
      const responses = await Promise.all(
        Array.from(
          { length: Math.min(4, pages - firstPage + 1) },
          (_, index) =>
            requestCachedEsi(
              pagePath(firstPage + index),
              orderSchema,
              undefined,
              { signal: AbortSignal.timeout(20000) },
              { skipCacheWrite: true },
            ),
        ),
      );
      for (const response of responses) {
        if (!response.data) throw new Error("Incomplete market order book.");
        const pageSource = sourceMetadata(response.headers, response.fromCache);
        if (pageSource.fetchedAt < source.fetchedAt) source.fetchedAt = pageSource.fetchedAt;
        if (pageSource.expiresAt < source.expiresAt) source.expiresAt = pageSource.expiresAt;
        await reduceValuationOrders(response.data, book.market, quotes, source, sellDepths);
      }
    }
    if (typeId !== undefined && !quotes.has(typeId)) {
      quotes.set(
        typeId,
        { typeId, regionId: book.market.regionId, minSell: null, maxBuy: null, ...source },
      );
    }
    for (const quote of quotes.values()) Object.assign(quote, source);
    if (typeId === undefined) {
      book.quotes = quotes;
      book.completeSource = source;
    }
    else {
      for (const [id, quote] of quotes) {
        book.quotes.delete(id);
        book.quotes.set(id, quote);
      }
      while (book.quotes.size > maxQuotesPerScope) {
        const oldest = book.quotes.keys().next().value;
        if (oldest === undefined) break;
        book.quotes.delete(oldest);
      }
      if (includeSellDepth) {
        const levels = sellDepths?.get(typeId)?.levels ?? new Map<number, number>();
        book.sellDepths.set(
          typeId,
          {
            levels: [...levels]
              .map(([price, quantity]) => ({ price, quantity }))
              .sort((left, right) => left.price - right.price),
            source,
          },
        );
      }
    }
  })().finally(() => {
    pendingBooks.delete(key);
  });
  pendingBooks.set(key, promise);
  return promise;
}

/** Refreshes a bounded scope with per-type requests and retains only compact quote summaries. */
async function marketQuotes(
  market: ValuationMarket,
  typeIds: number[],
  liquidityQuantities = new Map<number, number>(),
): Promise<ValuationQuote[]> {
  const book = quoteBook(market);
  const missing = typeIds.filter(
    (typeId) =>
      (!fresh(book.quotes.get(typeId)) && !fresh(book.completeSource))
      || (liquidityQuantities.has(typeId) && !fresh(book.sellDepths.get(typeId)?.source)),
  );
  const failedTypes = new Map<number, "error" | "rate_limited">();
  const refreshedTypes = new Set<number>();
  for (let offset = 0; offset < missing.length; offset += 4) {
    await Promise.all(
      missing
        .slice(offset, offset + 4)
        .map(async (typeId) => {
          try {
            await loadOrderSummary(book, typeId, liquidityQuantities.has(typeId));
            refreshedTypes.add(typeId);
          }
          catch (error: unknown) {
            failedTypes.set(typeId, marketFailureStatus(error));
          }
        }),
    );
  }
  const now = new Date().toISOString();
  return typeIds.map((typeId) => {
    const quote = book.quotes.get(typeId);
    const failedStatus = failedTypes.get(typeId);
    if (quote) {
      return {
        ...quote,
        status:
          failedStatus
          ?? (refreshedTypes.has(typeId) ? quote.status : fresh(quote) ? "cached" : "stale"),
      };
    }
    return {
      typeId,
      regionId: market.regionId,
      minSell: null,
      maxBuy: null,
      ...(
        book.completeSource ?? {
          fetchedAt: now,
          expiresAt: now,
          status: failedStatus ?? "cached",
        }
      ),
      ...(failedStatus === undefined ? {} : { status: failedStatus }),
    };
  });
}

/** Preserves rate-limit failures as distinct from an empty market response. */
function marketFailureStatus(error: unknown): "error" | "rate_limited" {
  if (typeof error !== "object" || error === null) return "error";
  const status: unknown = Reflect.get(error, "status");
  return status === 420 || status === 429 ? "rate_limited" : "error";
}

/** Reduces independently refreshed orders and regional history into replayable liquidity DTOs. */
async function loadMarketLiquidity(
  selectedMarket: ValuationMarket,
  requirements: z.infer<typeof valuationRefreshSchema>["liquidityQuantities"],
  quotes: ValuationQuote[],
): Promise<MarketLiquidity[]> {
  const quoteByType = new Map(quotes.map((quote) => [quote.typeId, quote]));
  const results: MarketLiquidity[] = [];
  for (let offset = 0; offset < requirements.length; offset += 4) {
    const batch = await Promise.all(
      requirements
        .slice(offset, offset + 4)
        .map(async ({ typeId }) => {
          const quote = quoteByType.get(typeId);
          const market =
            quote && quote.regionId !== selectedMarket.regionId
              ? { regionId: quote.regionId }
              : selectedMarket;
          const book = quoteBook(market);
          const orderSource = quote ? quoteSource(quote) : failedSource("error");
          let history: Awaited<ReturnType<typeof getSevenDayMarketMetrics>> | undefined;
          let historySource = failedSource("error");
          try {
            history = await getSevenDayMarketMetrics(quote?.regionId ?? market.regionId, typeId);
            historySource = {
              fetchedAt: history.fetchedAt,
              expiresAt: history.expiresAt,
              status: history.status,
            };
          }
          catch (error: unknown) {
            historySource = failedSource(marketFailureStatus(error));
          }
          const cachedDepth = book.sellDepths.get(typeId);
          return {
            version: 1 as const,
            typeId,
            regionId: quote?.regionId ?? market.regionId,
            sell: {
              scope: market.stationId === undefined ? ("regional" as const) : ("station" as const),
              levels: cachedDepth?.levels ?? [],
              source: orderSource,
            },
            buy: {
              price: quote?.maxBuy ?? null,
              scope:
                market.stationId === undefined
                  ? ("regional" as const)
                  : ("hub_applicable" as const),
              source: orderSource,
            },
            history: {
              averageDailyVolume: history?.dailyVolume ?? null,
              daysWithData: history?.daysWithData ?? 0,
              windowDays: 7 as const,
              scope: "regional_proxy" as const,
              source: historySource,
            },
          };
        }),
    );
    results.push(...batch);
  }
  return results;
}

/** Copies order freshness without allowing an old quote to look current after a failed refresh. */
function quoteSource(quote: ValuationQuote): ValuationSnapshot["priceSource"] {
  return {
    fetchedAt: quote.fetchedAt,
    expiresAt: quote.expiresAt,
    status: quote.status,
  };
}

/** Creates an immediately unusable source marker for an independent refresh failure. */
function failedSource(status: "error" | "rate_limited"): ValuationSnapshot["priceSource"] {
  const now = new Date().toISOString();
  return { fetchedAt: now, expiresAt: now, status };
}

/** Derives cost-only bonuses from actual SDE targets, not the legacy time/cost field mapping. */
export async function resolveValuationFacilities(
  facilities: ValuationFacility[],
): Promise<ValuationFacility[]> {
  const [dogma, effects] = await Promise.all([getTypeDogma(), getDogmaEffects()]);
  return facilities.map((facility) => {
    if (facility.locationType === "station") {
      return {
        ...facility,
        costMultipliers: { manufacturing: 1, reaction: 1, copying: 1, invention: 1 },
      };
    }
    const structure = dogma.get(facility.typeId ?? 0);
    if (!structure) return { ...facility, costMultipliers: {} };
    const baseCost =
      structure.dogmaAttributes.find((entry) => entry.attributeID === 2601)?.value ?? 1;
    const costMultipliers = {
      manufacturing: baseCost,
      reaction: 1,
      copying: baseCost,
      invention: baseCost,
    };
    for (const rigId of facility.rigTypeIds) {
      const rig = dogma.get(rigId);
      if (!rig) continue;
      const securityAttribute =
        facility.securityStatus === undefined
          ? undefined
          : facility.securityStatus >= 0.45
            ? 2355
            : facility.securityStatus > 0
              ? 2356
              : 2357;
      const securityMultiplier = rig.dogmaAttributes.find(
        (entry) => entry.attributeID === securityAttribute,
      )?.value;
      for (const effect of rig.dogmaEffects ?? []) {
        for (const modifier of effects.get(effect.effectID)?.modifierInfo ?? []) {
          if (modifier.domain !== "structureID" || modifier.operation !== 6) continue;
          const activity =
            modifier.modifiedAttributeID === 2563
              ? "invention"
              : modifier.modifiedAttributeID === 2569
                ? "copying"
                : undefined;
          if (!activity) continue;
          const bonus = rig.dogmaAttributes.find(
            (entry) => entry.attributeID === modifier.modifyingAttributeID,
          )?.value;
          if (bonus === undefined || (bonus !== 0 && securityMultiplier === undefined)) continue;
          costMultipliers[activity] *= 1 + (bonus * (securityMultiplier ?? 1)) / 100;
        }
      }
    }
    return { ...facility, costMultipliers };
  });
}

/** Refreshes public financial data only; callers validate the bounded request at the API boundary. */
export async function refreshValuation(
  input: z.infer<typeof valuationRefreshSchema>,
): Promise<ValuationSnapshot> {
  const [data, blueprints, facilities] = await Promise.all([
    loadCostData(),
    getBlueprints(),
    resolveValuationFacilities(input.facilities),
  ]);
  const requestedTypes = [...new Set(input.typeIds)];
  const priceTypes = new Set(requestedTypes);
  for (const blueprint of input.blueprints) {
    for (const material of blueprints.byBlueprintId.get(blueprint.typeId)?.activities[
      blueprint.activity
    ]?.materials ?? []) priceTypes.add(material.typeID);
  }
  const liquidityTypes = input.liquidityQuantities.map((entry) => entry.typeId);
  const quoteTypes = [...new Set([...requestedTypes, ...liquidityTypes])];
  const ordinaryTypes = quoteTypes.filter((id) => id !== globalPlexMarket.typeId);
  const ordinaryLiquidity = new Map(
    input.liquidityQuantities
      .filter((entry) => entry.typeId !== globalPlexMarket.typeId)
      .map((entry) => [entry.typeId, entry.quantity]),
  );
  const quotes = await marketQuotes(input.market, ordinaryTypes, ordinaryLiquidity);
  const plexQuantity = input.liquidityQuantities.find(
    (entry) => entry.typeId === globalPlexMarket.typeId,
  );
  if (quoteTypes.includes(globalPlexMarket.typeId)) {
    quotes.push(
      ...(await marketQuotes(
        { regionId: globalPlexMarket.regionId },
        [globalPlexMarket.typeId],
        new Map(plexQuantity ? [[plexQuantity.typeId, plexQuantity.quantity]] : []),
      )),
    );
  }
  const liquidity = await loadMarketLiquidity(input.market, input.liquidityQuantities, quotes);
  return {
    version: 2,
    capturedAt: new Date().toISOString(),
    market: input.market,
    cloneState: input.cloneState,
    characterCloneStates: {},
    prices: Object.fromEntries([...priceTypes].map((id) => [id, data.prices.get(id) ?? null])),
    systems: Object.fromEntries(
      [...new Set(facilities.map((facility) => facility.systemId))].map((id) => [
        id,
        data.systems.get(id) ?? {},
      ]),
    ),
    priceSource: data.priceSource,
    indexSource: data.indexSource,
    facilities,
    quotes,
    liquidity,
  };
}
