import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  blueprintContractLookupRequestSchema,
  classifyBlueprintContract,
  findPublicBlueprintContracts,
  type PublicContractItem,
  type PublicContractListing,
} from "./contracts";
import { clearEsiRequestLogTimer } from "./logger";

after(() => {
  clearEsiRequestLogTimer();
});

const listing: PublicContractListing = {
  contract_id: 123,
  date_expired: "2027-01-02T00:00:00.000Z",
  date_issued: "2027-01-01T00:00:00.000Z",
  issuer_id: 456,
  issuer_corporation_id: 789,
  type: "item_exchange",
  price: 250,
};

const blueprint: PublicContractItem = {
  record_id: 1,
  type_id: 1001,
  quantity: 2,
  is_included: true,
  is_blueprint_copy: true,
  runs: 10,
  material_efficiency: 8,
  time_efficiency: 16,
};

void test("accepts a live priced blueprint-only package with its exact BPC attributes", () => {
  const result = classifyBlueprintContract(
    listing,
    [blueprint],
    1001,
    new Date("2027-01-01T12:00:00.000Z"),
  );
  assert.equal(result.allocatable, true);
  assert.equal(result.packageType, "blueprint_only");
  assert.equal(result.copyCount, 2);
  assert.equal(result.runsPerCopy, 10);
  assert.equal(result.materialEfficiency, 8);
  assert.equal(result.timeEfficiency, 16);
  assert.equal(result.price, 250);
});

void test("never allocates a mixed package or assigns its total price to the blueprint", () => {
  const result = classifyBlueprintContract(
    listing,
    [blueprint, { record_id: 2, type_id: 34, quantity: 100, is_included: true }],
    1001,
    new Date("2027-01-01T12:00:00.000Z"),
  );
  assert.equal(result.allocatable, false);
  assert.equal(result.packageType, "mixed");
  assert.equal(result.reason, "mixed_package");
  assert.equal(result.copyCount, 0);
});

void test("rejects expired, unsupported, and incomplete blueprint listings", () => {
  const now = new Date("2027-01-03T00:00:00.000Z");
  assert.equal(
    classifyBlueprintContract(listing, [blueprint], 1001, now).reason,
    "contract_expired",
  );
  assert.equal(
    classifyBlueprintContract({ ...listing, type: "auction" }, [blueprint], 1001).reason,
    "unsupported_contract_type",
  );
  assert.equal(
    classifyBlueprintContract(
      listing,
      [{ record_id: 3, type_id: 1001, quantity: 1, is_included: true }],
      1001,
    ).reason,
    "blueprint_data_incomplete",
  );
});

void test("validates bounded region and blueprint-type lookup requests", () => {
  assert.deepEqual(
    blueprintContractLookupRequestSchema.parse({
      regionId: "10000002",
      blueprintTypeIds: [1001],
    }),
    { regionId: 10000002, blueprintTypeIds: [1001] },
  );
  assert.equal(
    blueprintContractLookupRequestSchema.safeParse({
      regionId: 10000002,
      blueprintTypeIds: [1001, 1001],
    }).success,
    false,
  );
  assert.equal(
    blueprintContractLookupRequestSchema.safeParse({
      regionId: 10000002,
      blueprintTypeIds: [],
    }).success,
    false,
  );
});

void test("returns normalized candidates and reuses a completed server-side scan", async (context) => {
  const regionId = 20_000_000 + Math.floor(Math.random() * 1_000_000);
  const contractId = regionId + 1;
  const blueprintTypeId = 30_000_000 + Math.floor(Math.random() * 1_000_000);
  const now = new Date();
  const fetchedAt = now.toUTCString();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toUTCString();
  const requestedUrls: string[] = [];

  context.mock.method(
    globalThis,
    "fetch",
    (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      const headers = {
        date: fetchedAt,
        expires: expiresAt,
        "cache-control": "max-age=300",
      };
      if (url.includes(`/contracts/public/${regionId}/`)) {
        return Promise.resolve(
          Response.json(
            [
              {
                ...listing,
                contract_id: contractId,
                date_expired: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
              },
            ],
            { headers: { ...headers, "x-pages": "1" } },
          ),
        );
      }
      if (url.includes(`/contracts/public/items/${contractId}/`)) {
        return Promise.resolve(
          Response.json([{ ...blueprint, type_id: blueprintTypeId }], { headers }),
        );
      }
      throw new Error(`Unexpected ESI request: ${url}`);
    },
  );

  const request = { regionId, blueprintTypeIds: [blueprintTypeId] };
  const first = await findPublicBlueprintContracts(request, now);
  assert.equal(first.coverage.status, "complete");
  assert.equal(first.candidates[0].contracts.length, 1);
  assert.equal(first.candidates[0].contracts[0].totalPrice, 250);
  assert.equal(first.candidates[0].contracts[0].copyCount, 2);
  assert.equal("listing" in first, false);
  assert.equal("contracts" in first, false);
  assert.equal(requestedUrls.length, 2);

  const second = await findPublicBlueprintContracts(request, now);
  assert.deepEqual(second, first);
  assert.equal(requestedUrls.length, 2);
});

void test("limits each lookup to ten contract-detail requests", async (context) => {
  const regionId = 21_000_000 + Math.floor(Math.random() * 1_000_000);
  const blueprintTypeId = 31_000_000 + Math.floor(Math.random() * 1_000_000);
  const now = new Date();
  const headers = {
    date: now.toUTCString(),
    expires: new Date(now.getTime() + 5 * 60 * 1000).toUTCString(),
    "cache-control": "max-age=300",
  };
  const contractIds = Array.from({ length: 11 }, (_, index) => regionId + index + 1);
  const requestedUrls: string[] = [];

  context.mock.method(
    globalThis,
    "fetch",
    (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.includes(`/contracts/public/${regionId}/`)) {
        return Promise.resolve(
          Response.json(
            contractIds.map((contractId) => ({
              ...listing,
              contract_id: contractId,
              date_expired: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
            })),
            { headers: { ...headers, "x-pages": "1" } },
          ),
        );
      }
      const contractId = contractIds.find((candidateId) => url.includes(`/items/${candidateId}/`));
      if (contractId !== undefined) {
        return Promise.resolve(
          Response.json(
            [{ ...blueprint, record_id: contractId, type_id: blueprintTypeId }],
            { headers },
          ),
        );
      }
      throw new Error(`Unexpected ESI request: ${url}`);
    },
  );

  const result = await findPublicBlueprintContracts(
    { regionId, blueprintTypeIds: [blueprintTypeId] },
    now,
  );
  assert.equal(result.coverage.status, "in_progress");
  assert.equal(result.candidates[0].contracts.length, 10);
  assert.equal(requestedUrls.length, 11);
});
