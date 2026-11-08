import { z } from "zod";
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

export const publicContractPageRequestSchema = z.object({
  regionId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const inspectBlueprintContractRequestSchema = z.object({
  regionId: positiveId,
  page: z.number().int().min(1).max(1000),
  contractId: positiveId,
  blueprintTypeId: positiveId,
});

export type PublicContractListing = z.infer<typeof publicContractSchema>;
export type PublicContractItem = z.infer<typeof publicContractItemSchema>;

export type ContractSource = {
  fetchedAt: string;
  expiresAt: string;
  status: "fresh" | "cached";
};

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

/** Fetches one bounded page of publicly listed contracts in a region. */
export async function getPublicContractPage(regionId: number, page: number) {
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

/**
 * Inspects a contract only after confirming it appears in the supplied public listing page.
 * The page bound keeps lookup work to at most two ESI requests.
 */
export async function inspectPublicBlueprintContract(
  request: z.infer<typeof inspectBlueprintContractRequestSchema>,
  now = new Date(),
) {
  const listingPage = await getPublicContractPage(request.regionId, request.page);
  const listing = listingPage.contracts.find(
    (contract) => contract.contract_id === request.contractId,
  );
  if (!listing) return null;

  const itemResponse = await requestCachedEsi(
    `/contracts/public/items/${request.contractId}/`,
    z.array(publicContractItemSchema),
  );
  if (!itemResponse.data) throw new Error("Public contract items are unavailable.");

  return {
    listing,
    inspection: classifyBlueprintContract(listing, itemResponse.data, request.blueprintTypeId, now),
    sources: {
      listing: listingPage.source,
      items: contractSource(itemResponse.headers, itemResponse.fromCache),
    },
  };
}

/** Allows allocation only for a live, priced, blueprint-only package with known copy data. */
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
