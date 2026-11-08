import assert from "node:assert/strict";
import test from "node:test";
import { calculateJobInstallCost, roundIsk } from "./jobCosts";

void test("installation bonuses discount the system charge, not facility or SCC taxes", () => {
  const cost = calculateJobInstallCost({
    basisValue: 1_000_000,
    systemIndex: 0.05,
    costMultiplier: 0.95,
    facilityTaxRate: 0.01,
    alphaTaxRate: 0,
  });
  assert.equal(cost.systemCharge, 47_500);
  assert.equal(cost.facilityCharge, 10_000);
  assert.equal(cost.sccCharge, 40_000);
  assert.equal(cost.total, 97_500);
});

void test("unknown clone state or cost input remains incomplete rather than free", () => {
  const cost = calculateJobInstallCost({
    basisValue: 100,
    systemIndex: 0,
    costMultiplier: 1,
    facilityTaxRate: 0,
  });
  assert.equal(cost.total, null);
  assert.deepEqual(cost.missing, ["alphaTaxRate"]);
  assert.equal(cost.sccCharge, 4);
});

void test("zero prices are valid, invalid prices are not, and final ISK totals round to whole units", () => {
  const inputs = {
    systemIndex: 0.01,
    costMultiplier: 1,
    facilityTaxRate: 0.0025,
    alphaTaxRate: 0.0025,
  };
  assert.equal(calculateJobInstallCost({ ...inputs, basisValue: 0 }).total, 0);
  assert.equal(calculateJobInstallCost({ ...inputs, basisValue: Number.NaN }).total, null);
  const cost = calculateJobInstallCost({ ...inputs, basisValue: 123.45 });
  assert.ok(Math.abs((cost.total ?? 0) - 6.78975) < 1e-10);
  assert.equal(roundIsk(cost.total ?? 0), 7);
  assert.equal(roundIsk(6.49), 6);
  assert.equal(roundIsk(6.5), 7);
});
