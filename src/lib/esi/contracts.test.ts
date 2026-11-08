import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyBlueprintContract,
  inspectBlueprintContractRequestSchema,
  publicContractPageRequestSchema,
  type PublicContractItem,
  type PublicContractListing,
} from "./contracts";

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

void test("validates bounded listing and inspection requests", () => {
  assert.equal(
    publicContractPageRequestSchema.safeParse({ regionId: 10000002, page: 2 }).success,
    true,
  );
  assert.deepEqual(
    publicContractPageRequestSchema.parse({ regionId: "10000002", page: "2" }),
    { regionId: 10000002, page: 2 },
  );
  assert.equal(publicContractPageRequestSchema.safeParse({ regionId: 0, page: 2 }).success, false);
  assert.equal(
    inspectBlueprintContractRequestSchema.safeParse({
      regionId: 10000002,
      page: 1,
      contractId: 123,
      blueprintTypeId: 1001,
    }).success,
    true,
  );
  assert.equal(
    inspectBlueprintContractRequestSchema.safeParse({
      regionId: 10000002,
      page: 1,
      contractId: 0,
      blueprintTypeId: 1001,
    }).success,
    false,
  );
});
