import { z } from "zod";
import { randomUUID } from "node:crypto";
import { cache } from "@/cache/cache";
import { requestCachedEsi } from "./client";

const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const publicContractSchema = z.looseObject({
  contract_id: positiveId,
  date_expired: z.iso.datetime(),
  date_issued: z.iso.datetime(),
  issuer_id: positiveId,
  issuer_corporation_id: positiveId,
  type: z.enum(["unknown", "item_exchange", "auction", "courier", "loan"]),
  price: z.number().nonnegative().max(1e18).optional(),
  buyout: z.number().nonnegative().max(1e18).optional(),
  start_location_id: positiveId.optional(),
  end_location_id: positiveId.optional(),
  title: z.string().optional(),
});

const publicContractItemSchema = z.looseObject({
  record_id: positiveId,
  type_id: positiveId,
  quantity: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  is_included: z.boolean(),
  item_id: positiveId.optional(),
  is_blueprint_copy: z.boolean().optional(),
  runs: z.number().int().optional(),
  material_efficiency: z.number().int().min(0).max(10).optional(),
  time_efficiency: z.number().int().min(0).max(20).optional(),
});

export const blueprintContractLookupRequestSchema = z.object({
  regionId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  blueprintTypeIds: z
    .array(positiveId)
    .min(1)
    .max(50)
    .refine((typeIds) => new Set(typeIds).size === typeIds.length),
});

export type PublicContractListing = z.infer<typeof publicContractSchema>;
export type PublicContractItem = z.infer<typeof publicContractItemSchema>;

/** ESI source timestamps and cache state for a contract quote. */
export type ContractSource = {
  fetchedAt: string;
  expiresAt: string;
  status: "fresh" | "cached" | "stale";
};

export const blueprintContractCandidateSchema = z.object({
  contractId: positiveId,
  blueprintTypeId: positiveId,
  contractExpiresAt: z.iso.datetime(),
  totalPrice: z.number().positive().max(1e18),
  copyCount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  runsPerCopy: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  materialEfficiency: z.number().int().min(0).max(10),
  timeEfficiency: z.number().int().min(0).max(20),
  source: z.object({
    fetchedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    status: z.enum(["fresh", "cached", "stale"]),
  }),
});

/** Normalized, capacity-aware quote for one blueprint-only public contract. */
export type BlueprintContractCandidate = z.infer<typeof blueprintContractCandidateSchema>;

/** Persisted cursor and freshness boundary for one regional contract scan. */
const scanStateSchema = z.object({
  generation: z.string().min(1),
  page: z.number().int().min(1).max(1000),
  listingIndex: z.number().int().nonnegative(),
  totalPages: z.number().int().min(1).max(1000),
  pagesScanned: z.number().int().nonnegative(),
  sourceExpiresAt: z.iso.datetime().nullable(),
  passStartedAt: z.iso.datetime(),
  passCompletedAt: z.iso.datetime().nullable(),
});

type ContractScanState = z.infer<typeof scanStateSchema>;

const candidateCacheSchema = z.object({
  candidates: z
    .array(blueprintContractCandidateSchema.extend({ generation: z.string().min(1) }))
    .max(1000),
});

const scanStateTtlMs = 15 * 60 * 1000;
const candidateCacheTtlMs = 24 * 60 * 60 * 1000;
const completedScanRefreshMs = 15 * 60 * 1000;
const maxPagesPerLookup = 2;
const maxContractDetailsPerLookup = 10;
const contractDetailConcurrency = 5;
const contractScanLocks = new Map<number, Promise<void>>();

export type BlueprintContractInspection = {
  contractId: number;
  blueprintTypeId: number;
  packageType: "blueprint_only" | "mixed" | "no_matching_blueprint";
  allocatable: boolean;
  reason:
    | "eligible_blueprint_package"
    | "contract_expired"
    | "unsupported_contract_type"
    | "price_unavailable"
    | "mixed_package"
    | "no_matching_blueprint"
    | "blueprint_data_incomplete";
  price: number | null;
  copyCount: number;
  blueprintKind: "copy" | "original" | null;
  runsPerCopy: number | null;
  materialEfficiency: number | null;
  timeEfficiency: number | null;
};

/** Reduces ESI cache headers to source freshness without exposing response internals. */
function contractSource(headers: Headers, fromCache: boolean): ContractSource {
  const now = new Date().toISOString();
  const fetchedAtHeader = Date.parse(headers.get("date") ?? "");
  const expiresAtHeader = Date.parse(headers.get("expires") ?? "");
  return {
    fetchedAt: Number.isFinite(fetchedAtHeader) ? new Date(fetchedAtHeader).toISOString() : now,
    expiresAt: Number.isFinite(expiresAtHeader) ? new Date(expiresAtHeader).toISOString() : now,
    status: fromCache ? "cached" : "fresh",
  };
}

/** Fetches one server-only public-contract listing page.
 * @param regionId Region whose public contracts are being scanned.
 * @param page One-based ESI page number.
 * @returns Validated listing rows and source freshness metadata.
 */
async function getPublicContractPage(regionId: number, page: number) {
  const response = await requestCachedEsi(
    `/contracts/public/${regionId}/?page=${page}`,
    z.array(publicContractSchema),
  );
  if (!response.data) throw new Error("Public contracts are unavailable.");
  const pages = Number(response.headers.get("x-pages") ?? "1");
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > 1000) {
    throw new Error("ESI returned an invalid public-contract page count.");
  }
  return {
    contracts: response.data,
    page,
    pages,
    source: contractSource(response.headers, response.fromCache),
  };
}

/** Builds the cache key for one region's scan cursor.
 * @param regionId Public contract region ID.
 * @returns Cache key for the regional scan state.
 */
function scanStateKey(regionId: number) {
  return `esi:public-contract-scan:${regionId}`;
}

/** Builds the cache key for one blueprint type's candidate index.
 * @param regionId Public contract region ID.
 * @param blueprintTypeId SDE blueprint type ID.
 * @returns Cache key for the region/type candidate index.
 */
function candidateCacheKey(regionId: number, blueprintTypeId: number) {
  return `esi:public-contract-candidates:${regionId}:${blueprintTypeId}`;
}

/** Creates the first cursor state for a new regional crawl.
 * @param now Current time used as the pass start.
 * @returns Empty scan state with a unique generation ID.
 */
function createScanState(now: Date): ContractScanState {
  return {
    generation: randomUUID(),
    page: 1,
    listingIndex: 0,
    totalPages: 1,
    pagesScanned: 0,
    sourceExpiresAt: null,
    passStartedAt: now.toISOString(),
    passCompletedAt: null,
  };
}

/** Loads a valid scan cursor or starts a new pass when cached evidence expired.
 * @param regionId Public contract region ID.
 * @param now Current time used for freshness checks.
 * @returns Persisted or newly initialized scan state.
 */
async function readScanState(regionId: number, now: Date) {
  const cached = await cache.get<unknown>(scanStateKey(regionId));
  const parsed = scanStateSchema.safeParse(cached);
  if (!parsed.success) return createScanState(now);

  const completedAt = parsed.data.passCompletedAt ? Date.parse(parsed.data.passCompletedAt) : NaN;
  const sourceExpiresAt = parsed.data.sourceExpiresAt
    ? Date.parse(parsed.data.sourceExpiresAt)
    : NaN;
  if (
    (Number.isFinite(completedAt) && now.getTime() - completedAt >= completedScanRefreshMs)
    || (Number.isFinite(sourceExpiresAt) && sourceExpiresAt <= now.getTime())
  ) {
    return createScanState(now);
  }
  return parsed.data;
}

/** Reads only candidates from the active scan generation and annotates stale quotes.
 * @param regionId Public contract region ID.
 * @param blueprintTypeId SDE blueprint type ID.
 * @param generation Active regional scan generation.
 * @param now Current time used for contract and source expiry checks.
 * @returns Matching normalized contract candidates.
 */
async function readCandidates(
  regionId: number,
  blueprintTypeId: number,
  generation: string,
  now: Date,
) {
  const cached = await cache.get<unknown>(candidateCacheKey(regionId, blueprintTypeId));
  const parsed = candidateCacheSchema.safeParse(cached);
  if (!parsed.success) return [];
  return parsed.data.candidates
    .filter(
      (candidate) =>
        candidate.generation === generation
        && Date.parse(candidate.contractExpiresAt) > now.getTime(),
    )
    .map(({ generation: _generation, ...candidate }) => ({
      ...candidate,
      source: {
        ...candidate.source,
        status:
          Date.parse(candidate.source.expiresAt) <= now.getTime()
            ? ("stale" as const)
            : candidate.source.status,
      },
    }));
}

/** Merges one inspected candidate into the region/type cache.
 * @param regionId Public contract region ID.
 * @param generation Active regional scan generation.
 * @param candidate Validated normalized contract candidate.
 * @returns A promise that resolves after the bounded index is stored.
 */
async function saveCandidate(
  regionId: number,
  generation: string,
  candidate: BlueprintContractCandidate,
) {
  const key = candidateCacheKey(regionId, candidate.blueprintTypeId);
  const cached = await cache.get<unknown>(key);
  const parsed = candidateCacheSchema.safeParse(cached);
  const existing = parsed.success
    ? parsed.data.candidates.filter((entry) => entry.generation === generation)
    : [];
  const candidates = existing.filter((entry) => entry.contractId !== candidate.contractId);
  candidates.push({ ...candidate, generation });
  candidates.sort(
    (left, right) => left.totalPrice / left.copyCount - right.totalPrice / right.copyCount,
  );
  await cache.set(key, { candidates: candidates.slice(0, 1000) }, candidateCacheTtlMs);
}

/** Inspects one plausible listing and reduces eligible blueprint-only BPCs.
 * @param listing Validated public contract listing row.
 * @param listingSource Freshness metadata for its listing page.
 * @param now Current time used to reject expired contracts.
 * @returns A normalized candidate, or null when the listing is not allocatable.
 */
async function inspectListingForCandidates(
  listing: PublicContractListing,
  listingSource: ContractSource,
  now: Date,
): Promise<BlueprintContractCandidate | null> {
  const response = await requestCachedEsi(
    `/contracts/public/items/${listing.contract_id}/`,
    z.array(publicContractItemSchema),
  );
  if (!response.data) throw new Error("Public contract items are unavailable.");

  const includedItems = response.data.filter((item) => item.is_included);
  if (includedItems.length === 0) return null;
  const blueprintTypeIds = new Set(includedItems.map((item) => item.type_id));
  if (blueprintTypeIds.size !== 1) return null;

  const blueprintTypeId = includedItems[0].type_id;
  const inspection = classifyBlueprintContract(listing, response.data, blueprintTypeId, now);
  if (
    !inspection.allocatable
    || inspection.blueprintKind !== "copy"
    || inspection.price === null
    || inspection.price <= 0
    || inspection.runsPerCopy === null
    || inspection.materialEfficiency === null
    || inspection.timeEfficiency === null
  ) return null;

  const itemSource = contractSource(response.headers, response.fromCache);
  const source: ContractSource = {
    fetchedAt:
      Date.parse(listingSource.fetchedAt) >= Date.parse(itemSource.fetchedAt)
        ? listingSource.fetchedAt
        : itemSource.fetchedAt,
    expiresAt:
      Date.parse(listingSource.expiresAt) <= Date.parse(itemSource.expiresAt)
        ? listingSource.expiresAt
        : itemSource.expiresAt,
    status:
      listingSource.status === "cached" || itemSource.status === "cached" ? "cached" : "fresh",
  };
  const sourceExpiresAt = Date.parse(source.expiresAt);
  const contractExpiresAt = Date.parse(listing.date_expired);
  if (sourceExpiresAt <= now.getTime() || contractExpiresAt <= now.getTime()) return null;

  return {
    contractId: listing.contract_id,
    blueprintTypeId,
    contractExpiresAt: listing.date_expired,
    totalPrice: inspection.price,
    copyCount: inspection.copyCount,
    runsPerCopy: inspection.runsPerCopy,
    materialEfficiency: inspection.materialEfficiency,
    timeEfficiency: inspection.timeEfficiency,
    source,
  };
}

/** Inspects a small group concurrently while returning cache writes to the caller.
 * @param listings Plausible item-exchange listings from one page.
 * @param listingSource Freshness metadata for the listing page.
 * @param now Current time used for expiry checks.
 * @returns Candidates found in the detail responses.
 */
async function inspectListingBatch(
  listings: PublicContractListing[],
  listingSource: ContractSource,
  now: Date,
): Promise<BlueprintContractCandidate[]> {
  const found: BlueprintContractCandidate[] = [];
  for (let offset = 0; offset < listings.length; offset += contractDetailConcurrency) {
    const batch = await Promise.all(
      listings
        .slice(offset, offset + contractDetailConcurrency)
        .map((listing) => inspectListingForCandidates(listing, listingSource, now)),
    );
    found.push(
      ...batch.filter((candidate): candidate is BlueprintContractCandidate => candidate !== null),
    );
  }
  return found;
}

/** Advances a bounded regional crawl and keeps all raw ESI contract data server-side.
 * @param regionId Public contract region ID.
 * @param now Current time used to enforce the scan freshness boundary.
 * @returns Updated cursor and coverage metadata.
 */
async function advanceContractScan(regionId: number, now: Date) {
  const state = await readScanState(regionId, now);
  if (state.passCompletedAt) return state;

  let pagesFetched = 0;
  let detailsFetched = 0;
  while (pagesFetched < maxPagesPerLookup && detailsFetched < maxContractDetailsPerLookup) {
    const page = await getPublicContractPage(regionId, state.page);
    pagesFetched += 1;
    state.totalPages = page.pages;
    const pageSourceExpiresAt = Date.parse(page.source.expiresAt);
    const previousSourceExpiresAt = state.sourceExpiresAt
      ? Date.parse(state.sourceExpiresAt)
      : Number.POSITIVE_INFINITY;
    if (pageSourceExpiresAt < previousSourceExpiresAt) {
      state.sourceExpiresAt = page.source.expiresAt;
    }
    if (state.page > page.pages) {
      state.passCompletedAt = now.toISOString();
      break;
    }

    const plausibleListings = page.contracts
      .slice(state.listingIndex)
      .filter(
        (listing) =>
          listing.type === "item_exchange"
          && listing.price !== undefined
          && listing.price > 0
          && Date.parse(listing.date_expired) > now.getTime(),
      );
    const remainingDetails = maxContractDetailsPerLookup - detailsFetched;
    const batch = plausibleListings.slice(0, remainingDetails);
    const found = await inspectListingBatch(batch, page.source, now);
    for (const candidate of found) {
      await saveCandidate(regionId, state.generation, candidate);
    }
    detailsFetched += batch.length;

    if (batch.length < plausibleListings.length) {
      const lastProcessed = plausibleListings[batch.length - 1];
      const lastIndex = page.contracts.findIndex(
        (listing) => listing.contract_id === lastProcessed.contract_id,
      );
      state.listingIndex = lastIndex + 1;
      break;
    }

    state.listingIndex = page.contracts.length;
    state.pagesScanned += 1;
    state.page += 1;
    state.listingIndex = 0;
    if (state.page > page.pages) {
      state.passCompletedAt = now.toISOString();
      break;
    }
  }

  if (state.sourceExpiresAt && Date.parse(state.sourceExpiresAt) <= now.getTime()) {
    const resetState = createScanState(now);
    await cache.set(scanStateKey(regionId), resetState, scanStateTtlMs);
    return resetState;
  }
  await cache.set(scanStateKey(regionId), state, scanStateTtlMs);
  return state;
}

/** Shares an in-flight regional scan with concurrent requests in this server process.
 * @param regionId Public contract region ID.
 * @param now Current time used for scan freshness checks.
 * @returns Current cursor after the bounded scan advance.
 */
async function advanceContractScanOnce(regionId: number, now: Date) {
  const current = contractScanLocks.get(regionId);
  if (current) {
    await current;
    return readScanState(regionId, now);
  }
  const pending = advanceContractScan(regionId, now);
  contractScanLocks.set(
    regionId,
    pending.then(() => undefined),
  );
  try {
    return await pending;
  }
  finally {
    contractScanLocks.delete(regionId);
  }
}

/** Returns cached, normalized BPC candidates and honest coverage for the regional scan.
 * @param request Region and requested blueprint type IDs.
 * @param now Current time used for expiry checks.
 * @returns Normalized candidates and scan coverage, without raw contract rows.
 */
export async function findPublicBlueprintContracts(
  request: z.infer<typeof blueprintContractLookupRequestSchema>,
  now = new Date(),
) {
  const state = await advanceContractScanOnce(request.regionId, now);
  const candidates = await Promise.all(
    request.blueprintTypeIds.map(async (blueprintTypeId) => ({
      blueprintTypeId,
      contracts: await readCandidates(request.regionId, blueprintTypeId, state.generation, now),
    })),
  );
  return {
    regionId: request.regionId,
    candidates,
    coverage: {
      status: state.passCompletedAt ? ("complete" as const) : ("in_progress" as const),
      pagesScanned: state.pagesScanned,
      totalPages: state.totalPages,
      nextPage: state.page,
      sourceExpiresAt: state.sourceExpiresAt,
      passStartedAt: state.passStartedAt,
      passCompletedAt: state.passCompletedAt,
    },
  };
}

/** Allows allocation only for a live, priced, blueprint-only package with known copy data.
 * @param listing Validated public contract listing row.
 * @param items Validated contract item detail rows.
 * @param blueprintTypeId Blueprint type being checked.
 * @param now Current time used to reject expired contracts.
 * @returns Eligibility decision and exact BPC package attributes.
 */
export function classifyBlueprintContract(
  listing: PublicContractListing,
  items: PublicContractItem[],
  blueprintTypeId: number,
  now = new Date(),
): BlueprintContractInspection {
  const includedItems = items.filter((item) => item.is_included);
  const blueprints = includedItems.filter((item) => item.type_id === blueprintTypeId);
  const hasOnlyRequestedBlueprints =
    includedItems.length > 0 && blueprints.length === includedItems.length;
  const packageType =
    blueprints.length === 0
      ? "no_matching_blueprint"
      : hasOnlyRequestedBlueprints
        ? "blueprint_only"
        : "mixed";
  const firstBlueprint = blueprints[0];
  const copyCount = blueprints.reduce((total, item) => total + item.quantity, 0);
  const hasConsistentBlueprintData =
    blueprints.length > 0
    && blueprints.every(
      (item) =>
        item.is_blueprint_copy !== undefined
        && item.runs !== undefined
        && item.material_efficiency !== undefined
        && item.time_efficiency !== undefined
        && item.quantity > 0
        && (item.is_blueprint_copy ? item.runs > 0 : item.runs === -1),
    )
    && blueprints.every((item) => item.is_blueprint_copy === firstBlueprint.is_blueprint_copy)
    && blueprints.every((item) => item.runs === firstBlueprint.runs)
    && blueprints.every((item) => item.material_efficiency === firstBlueprint.material_efficiency)
    && blueprints.every((item) => item.time_efficiency === firstBlueprint.time_efficiency);
  const price = listing.type === "item_exchange" ? listing.price : undefined;
  const expired = Date.parse(listing.date_expired) <= now.getTime();

  let reason: BlueprintContractInspection["reason"] = "eligible_blueprint_package";
  if (expired) reason = "contract_expired";
  else if (listing.type !== "item_exchange") reason = "unsupported_contract_type";
  else if (price === undefined || !Number.isFinite(price)) reason = "price_unavailable";
  else if (packageType === "no_matching_blueprint") reason = "no_matching_blueprint";
  else if (packageType === "mixed") reason = "mixed_package";
  else if (!hasConsistentBlueprintData) reason = "blueprint_data_incomplete";

  const allocatable = reason === "eligible_blueprint_package";
  return {
    contractId: listing.contract_id,
    blueprintTypeId,
    packageType,
    allocatable,
    reason,
    price: price ?? null,
    copyCount: packageType === "blueprint_only" && hasConsistentBlueprintData ? copyCount : 0,
    blueprintKind:
      packageType === "blueprint_only" && hasConsistentBlueprintData
        ? firstBlueprint.is_blueprint_copy
          ? "copy"
          : "original"
        : null,
    runsPerCopy:
      packageType === "blueprint_only" && hasConsistentBlueprintData
        ? (firstBlueprint.runs ?? null)
        : null,
    materialEfficiency:
      packageType === "blueprint_only" && hasConsistentBlueprintData
        ? (firstBlueprint.material_efficiency ?? null)
        : null,
    timeEfficiency:
      packageType === "blueprint_only" && hasConsistentBlueprintData
        ? (firstBlueprint.time_efficiency ?? null)
        : null,
  };
}
