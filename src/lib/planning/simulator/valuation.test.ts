import assert from "node:assert/strict";
import test from "node:test";
import { loadSimulationContext } from "./context";
import { calculateJobInstallCost, roundIsk } from "./jobCosts";
import { parseSimulatorRequest } from "./schema";
import { simulateIndustry, simulationInputHash } from "./simulate";
import {
  calculateBlueprintEiv,
  collectValuationRequirements,
  summarizeInstallCosts,
  valueSimulation,
} from "./valuation";
import { valuationSnapshotSchema, type ValuationSnapshot } from "./valuationSnapshot";

/** Existing SDE-backed all-activity scenario, with no network or private inventory dependencies. */
function financialRequest() {
  return parseSimulatorRequest({
    stockpiles: [
      {
        id: "financial",
        name: "Financial",
        locations: {
          stock: 10,
          manufacturing: 20,
          reactions: 30,
          reprocessing: 40,
          copying: 50,
          invention: 60,
        },
        items: [
          { typeId: 33824, quantity: 29, me: 0, te: 0, fromCompression: false },
          { typeId: 16672, quantity: 20, me: 0, te: 0, fromCompression: false },
          { typeId: 18, quantity: 99, me: 0, te: 0, fromCompression: false },
        ],
      },
    ],
    assets: [],
    settings: { includeCorporationAssets: false, buildBlacklist: [], buyBlacklist: [] },
    simulation: { version: 1, schedulingEnabled: false },
  });
}

/** Builds deterministic fixture prices from the scenario's actual SDE dependency types. */
async function financialFixture() {
  const request = financialRequest();
  const result = await simulateIndustry(request);
  const context = await loadSimulationContext();
  const requirements = collectValuationRequirements(result);
  const ids = new Set(requirements.typeIds);
  for (const blueprint of requirements.blueprints) {
    for (const material of context.blueprints.byBlueprintId.get(blueprint.typeId)?.activities[
      blueprint.activity
    ]?.materials ?? []) ids.add(material.typeID);
  }
  const source = {
    fetchedAt: "2026-11-05T00:00:00.000Z",
    expiresAt: "2026-11-05T01:00:00.000Z",
    status: "cached" as const,
  };
  const snapshot: ValuationSnapshot = {
    version: 2,
    capturedAt: source.fetchedAt,
    market: { regionId: 10000002 },
    cloneState: "omega",
    characterCloneStates: {},
    prices: Object.fromEntries([...ids].map((id) => [id, 10.1234])),
    systems: {
      "30000142": { manufacturing: 0.01, reaction: 0.02, copying: 0.03, invention: 0.04 },
    },
    priceSource: source,
    indexSource: source,
    facilities: [20, 30, 40, 50, 60].map((locationId) => ({
      locationId,
      systemId: 30000142,
      locationType: "station",
      rigTypeIds: [],
      taxRates: { reprocessing: 0.05 },
      costMultipliers: { manufacturing: 1, reaction: 1, copying: 1, invention: 1 },
    })),
    quotes: [],
    liquidity: [],
  };
  return { request, result, context, snapshot };
}

void test("values all five activities from unmodified SDE inputs without changing quantities", async () => {
  const { request, result, context, snapshot } = await financialFixture();
  const original = structuredClone(result);
  request.valuation = snapshot;
  valueSimulation(result, request, context);
  assert.equal(result.valuation?.incompleteJobCount, 0);
  assert.ok((result.valuation.totalInstallCost ?? 0) > 0);
  for (const job of [...result.lists.manufacturingJobs, ...result.lists.reactionJobs]) {
    assert.ok(job.installCost);
    const eiv = calculateBlueprintEiv(
      job.blueprint.blueprintTypeId,
      job.activity,
      context.blueprints.byBlueprintId,
      snapshot.prices,
    );
    assert.equal(
      job.installCost.total,
      roundIsk(
        (eiv.value ?? 0) * job.requiredRuns * (job.activity === "reaction" ? 0.0625 : 0.0525),
      ),
    );
  }
  for (const job of result.lists.bpcToCopy) {
    const eiv = calculateBlueprintEiv(
      job.blueprintTypeId,
      "manufacturing",
      context.blueprints.byBlueprintId,
      snapshot.prices,
    );
    assert.equal(
      job.installCost?.total,
      roundIsk((eiv.value ?? 0) * job.copies * job.licensedRunsPerCopy * 0.02 * 0.0725),
    );
  }
  for (const job of result.lists.inventionJobs) {
    const eiv = calculateBlueprintEiv(
      job.outputBlueprintTypeId,
      "manufacturing",
      context.blueprints.byBlueprintId,
      snapshot.prices,
    );
    assert.equal(job.installCost?.total, roundIsk((eiv.value ?? 0) * job.attempts * 0.02 * 0.0825));
  }
  assert.ok(
    result.lists.reprocessingJobs.every((group) =>
      group.jobs.every((job) => job.installCost?.total !== null),
    ),
  );
  assert.deepEqual(result.lists.planItems, original.lists.planItems);
  assert.deepEqual(result.lists.materialsToBuy, original.lists.materialsToBuy);
  assert.deepEqual(result.lists.haulingTasks, original.lists.haulingTasks);
});

void test("collects aggregated liquidity quantities from purchases and remaining production demand", async () => {
  const { result } = await financialFixture();
  const requirements = collectValuationRequirements(result);
  const expected = new Map<number, number>();
  for (const purchase of result.lists.materialsToBuy) {
    expected.set(purchase.typeId, (expected.get(purchase.typeId) ?? 0) + purchase.quantity);
  }
  for (const job of [...result.lists.manufacturingJobs, ...result.lists.reactionJobs]) {
    for (const contribution of job.demandContributions) {
      expected.set(
        job.productTypeId,
        (expected.get(job.productTypeId) ?? 0) + contribution.quantity,
      );
    }
  }
  assert.deepEqual(
    requirements.liquidityQuantities,
    [...expected]
      .map(([typeId, quantity]) => ({ typeId, quantity }))
      .sort((left, right) => left.typeId - right.typeId),
  );
});

void test("aggregates fee components and rounds the final total to whole ISK", async () => {
  const { request, result, context, snapshot } = await financialFixture();
  const job = result.lists.manufacturingJobs[0];
  job.requiredRuns = 3;
  job.installs = [1, 2].map((runs, index) => ({
    installId: `install-${index}`,
    slotKey: `${index + 1}:M:0`,
    characterId: index + 1,
    slotIndex: 0,
    runs,
    startOffsetSeconds: 0,
    endOffsetSeconds: 10,
    durationSeconds: 10,
    readiness: "after-purchase",
    inputs: [],
  }));
  snapshot.characterCloneStates["1"] = "alpha";
  request.valuation = snapshot;
  valueSimulation(result, request, context);
  const eiv = calculateBlueprintEiv(
    job.blueprint.blueprintTypeId,
    "manufacturing",
    context.blueprints.byBlueprintId,
    snapshot.prices,
  );
  const costFor = (runs: number, alphaTaxRate: number) =>
    calculateJobInstallCost({
      basisValue: (eiv.value ?? 0) * runs,
      systemIndex: 0.01,
      costMultiplier: 1,
      facilityTaxRate: 0.0025,
      alphaTaxRate,
    });
  const alphaCost = costFor(1, 0.0025);
  const omegaCost = costFor(2, 0);
  const sumKnown = (left: number | null, right: number | null) => {
    assert.notEqual(left, null);
    assert.notEqual(right, null);
    return (left ?? 0) + (right ?? 0);
  };
  const jobCost = job.installCost;
  assert.ok(jobCost);
  assert.equal(jobCost.total, roundIsk((alphaCost.total ?? 0) + (omegaCost.total ?? 0)));
  assert.equal(jobCost.basisValue, sumKnown(alphaCost.basisValue, omegaCost.basisValue));
  assert.equal(jobCost.systemCharge, sumKnown(alphaCost.systemCharge, omegaCost.systemCharge));
  assert.equal(
    jobCost.facilityCharge,
    sumKnown(alphaCost.facilityCharge, omegaCost.facilityCharge),
  );
  assert.equal(jobCost.sccCharge, sumKnown(alphaCost.sccCharge, omegaCost.sccCharge));
  assert.equal(jobCost.alphaCharge, sumKnown(alphaCost.alphaCharge, omegaCost.alphaCharge));
});

void test("missing adjusted prices and unknown clone state leave the aggregate job cost unavailable", async () => {
  const { request, result, context, snapshot } = await financialFixture();
  snapshot.prices = {};
  snapshot.cloneState = "unknown";
  request.valuation = snapshot;
  valueSimulation(result, request, context);
  assert.equal(result.valuation?.totalInstallCost, null);
  assert.ok(result.valuation.incompleteJobCount > 0);
  const firstJobCost = result.lists.manufacturingJobs[0].installCost;
  assert.ok(firstJobCost);
  assert.ok(firstJobCost.missing.includes("alphaTaxRate"));
});

void test("financial snapshots participate in replay hashes but not the planner change indicator", async () => {
  const { request, snapshot } = await financialFixture();
  const originalHash = simulationInputHash(request);
  request.valuation = snapshot;
  const valued = await simulateIndustry(request);
  assert.notEqual(valued.metadata.normalizedInputHash, originalHash);
  assert.equal(valued.metadata.planningInputHash, originalHash);
  const replay = await simulateIndustry(parseSimulatorRequest(JSON.parse(JSON.stringify(request))));
  assert.deepEqual(replay.valuation, valued.valuation);
  snapshot.prices["34"] = 999;
  assert.notEqual(simulationInputHash(request), valued.metadata.normalizedInputHash);
});

void test("validates financial rates, scope and non-finite prices at the API boundary", async () => {
  const { snapshot } = await financialFixture();
  assert.ok(valuationSnapshotSchema.safeParse(snapshot).success);
  assert.equal(
    valuationSnapshotSchema.safeParse({ ...snapshot, prices: { "34": Number.NaN } }).success,
    false,
  );
  assert.equal(
    valuationSnapshotSchema.safeParse({
      ...snapshot,
      market: { regionId: 10000002, stationId: 60003760 },
    }).success,
    false,
  );
  assert.equal(
    valuationSnapshotSchema.safeParse({
      ...snapshot,
      facilities: [{ ...snapshot.facilities[0], taxRates: { manufacturing: 10 } }],
    }).success,
    false,
  );
});

void test("marks the aggregate cost incomplete when an install input is missing", () => {
  const cost = calculateJobInstallCost({
    basisValue: 1_000,
    systemIndex: 0.1,
    costMultiplier: 1,
    facilityTaxRate: 0.01,
  });
  const summary = summarizeInstallCosts([cost]);
  assert.equal(summary.total, null);
  assert.ok(summary.missing.includes("alphaTaxRate"));
});

void test("caps public refresh type-book workload", async () => {
  const { snapshot } = await financialFixture();
  assert.equal(
    valuationSnapshotSchema.safeParse({
      ...snapshot,
      quotes: new Array(10001).fill(snapshot.quotes[0]),
    }).success,
    false,
  );
});
