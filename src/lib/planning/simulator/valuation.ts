import type { SimulationContext } from "./context";
import {
  calculateJobInstallCost,
  industryTaxPolicy,
  roundIsk,
  type JobInstallCost,
} from "./jobCosts";
import type { SimulationJobCostSummary, SimulationRequestV1, SimulationResultV2 } from "./types";
import type { ValuationSnapshot } from "./valuationSnapshot";
import { productionGroupForType } from "@/lib/planning/productionGroups";

/** Price dependencies of one unmodified SDE activity. */
export interface BlueprintEiv {
  value: number | null;
  missing: string[];
}

/** Calculates a single run's EIV without ME, output quantity division or recursive expansion. */
export function calculateBlueprintEiv(
  blueprintTypeId: number,
  activity: "manufacturing" | "reaction",
  blueprints: SimulationContext["blueprints"]["byBlueprintId"],
  prices: ValuationSnapshot["prices"],
): BlueprintEiv {
  const materials = blueprints.get(blueprintTypeId)?.activities[activity]?.materials;
  if (!materials) return { value: null, missing: [`blueprint:${blueprintTypeId}:${activity}`] };
  const missing: string[] = [];
  const availablePrices: Partial<ValuationSnapshot["prices"]> = prices;
  let value = 0;
  for (const material of materials) {
    const price = availablePrices[String(material.typeID)];
    if (price === undefined || price === null) missing.push(`adjusted-price:${material.typeID}`);
    else value += material.quantity * price;
  }
  return { value: missing.length === 0 && Number.isFinite(value) ? value : null, missing };
}

/** Aggregates install fee components for one job without retaining its individual installs. */
export function summarizeInstallCosts(
  installCosts: readonly JobInstallCost[],
): SimulationJobCostSummary {
  const missing = [...new Set(installCosts.flatMap((cost) => cost.missing))];
  const sumField = (select: (cost: JobInstallCost) => number | null) => {
    const values = installCosts.map(select).filter((value): value is number => value !== null);
    return values.length === installCosts.length
      ? values.reduce((sum, value) => sum + value, 0)
      : null;
  };
  const total = installCosts.every((cost) => cost.total !== null)
    ? roundIsk(installCosts.reduce((sum, cost) => sum + (cost.total ?? 0), 0))
    : null;
  return {
    basisValue: sumField((cost) => cost.basisValue),
    systemCharge: sumField((cost) => cost.systemCharge),
    facilityCharge: sumField((cost) => cost.facilityCharge),
    sccCharge: sumField((cost) => cost.sccCharge),
    alphaCharge: sumField((cost) => cost.alphaCharge),
    total,
    missing,
  };
}

/** Collects exact result types and blueprint cost dependencies, not unrelated inventory. */
export function collectValuationRequirements(result: SimulationResultV2) {
  const types = new Set<number>();
  const liquidityQuantities = new Map<number, number>();
  const blueprints = new Map<string, { typeId: number; activity: "manufacturing" | "reaction" }>();
  const addLiquidityQuantity = (typeId: number, quantity: number) => {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) return;
    const total = (liquidityQuantities.get(typeId) ?? 0) + quantity;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError(`Market quantity exceeds the safe integer range for type ${typeId}.`);
    }
    liquidityQuantities.set(typeId, total);
  };
  for (const bucket of [...result.lists.planItems, ...(result.lists.surplusItems ?? [])]) {
    for (const row of bucket.items) types.add(row.typeId);
  }
  for (const row of [
    ...result.lists.materialsToBuy,
    ...result.lists.bpoToBuy,
    ...result.lists.haulingTasks,
  ]) {
    types.add(row.typeId);
  }
  for (const purchase of result.lists.materialsToBuy) {
    addLiquidityQuantity(purchase.typeId, purchase.quantity);
  }
  for (const job of [...result.lists.manufacturingJobs, ...result.lists.reactionJobs]) {
    types.add(job.productTypeId);
    for (const contribution of job.demandContributions) {
      addLiquidityQuantity(job.productTypeId, contribution.quantity);
    }
    types.add(job.blueprint.blueprintTypeId);
    blueprints.set(
      `${job.activity}:${job.blueprint.blueprintTypeId}`,
      {
        typeId: job.blueprint.blueprintTypeId,
        activity: job.activity,
      },
    );
    for (const input of job.inputs) types.add(input.typeId);
  }
  for (const job of [...result.lists.bpcToCopy, ...result.lists.inventionJobs]) {
    const typeId = "blueprintTypeId" in job ? job.blueprintTypeId : job.outputBlueprintTypeId;
    blueprints.set(`manufacturing:${typeId}`, { typeId, activity: "manufacturing" });
    types.add(typeId);
    for (const input of job.inputs) types.add(input.typeId);
    if ("sourceBlueprintTypeId" in job) types.add(job.sourceBlueprintTypeId);
  }
  for (const group of result.lists.reprocessingJobs) {
    types.add(group.sourceTypeId);
    for (const job of group.jobs) for (const output of job.yields) types.add(output.typeId);
  }
  return {
    typeIds: [...types].sort((left, right) => left - right),
    liquidityQuantities: [...liquidityQuantities]
      .map(([typeId, quantity]) => ({ typeId, quantity }))
      .sort((left, right) => left.typeId - right.typeId),
    blueprints: [...blueprints.values()],
  };
}

/** Annotates final jobs with deterministic financial estimates using an immutable input snapshot. */
export function valueSimulation(
  result: SimulationResultV2,
  request: SimulationRequestV1,
  context: Pick<SimulationContext, "blueprints" | "types" | "groups" | "productionGroups">,
): void {
  const snapshot = request.valuation;
  if (!snapshot) return;
  const facilities = new Map(
    snapshot.facilities.map((facility) => [facility.locationId, facility]),
  );
  const eivs = new Map<string, BlueprintEiv>();
  const costsByInputs = new Map<string, JobInstallCost>();
  const summaries: SimulationJobCostSummary[] = [];
  const systems: Partial<ValuationSnapshot["systems"]> = snapshot.systems;
  const prices: Partial<ValuationSnapshot["prices"]> = snapshot.prices;
  const costFor = (
    locationId: number,
    activity: "manufacturing" | "reaction" | "copying" | "invention",
    blueprintTypeId: number,
    units: number,
    characterId?: number,
    productTypeId?: number,
  ): JobInstallCost => {
    const basisActivity = activity === "reaction" ? "reaction" : "manufacturing";
    const key = `${basisActivity}:${blueprintTypeId}`;
    let eiv = eivs.get(key);
    if (!eiv) {
      eiv = calculateBlueprintEiv(
        blueprintTypeId,
        basisActivity,
        context.blueprints.byBlueprintId,
        snapshot.prices,
      );
      eivs.set(key, eiv);
    }
    const facility = facilities.get(locationId);
    const type = productTypeId === undefined ? undefined : context.types.get(productTypeId);
    const group = productionGroupForType(type, context.groups, context.productionGroups)?.key;
    const taxRate =
      activity === "manufacturing" && type && (type.groupID === 30 || type.groupID === 659)
        ? facility?.manufacturingSupercapitalTaxRate
        : activity === "manufacturing" && group === "capitalShips"
          ? facility?.manufacturingCapitalTaxRate
          : activity === "reaction" && group === "biochemicalReactions"
            ? facility?.reactionTaxRates?.biochemical
            : activity === "reaction" && group === "compositeReactions"
              ? facility?.reactionTaxRates?.composite
              : activity === "reaction" && group === "hybridReactions"
                ? facility?.reactionTaxRates?.hybrid
                : facility?.taxRates[activity];
    const clone =
      (characterId === undefined ? undefined : snapshot.characterCloneStates[String(characterId)])
      ?? snapshot.cloneState;
    const basisValue =
      eiv.value === null
        ? null
        : eiv.value * units * (activity === "copying" || activity === "invention" ? 0.02 : 1);
    const systemIndex = facility ? systems[String(facility.systemId)]?.[activity] : undefined;
    const costMultiplier = facility?.costMultipliers[activity];
    const facilityTaxRate =
      facility?.locationType === "station" ? industryTaxPolicy.npcFacilityRate : taxRate;
    const alphaTaxRate =
      clone === "unknown" ? null : clone === "alpha" ? industryTaxPolicy.alphaRate : 0;
    const costKey = JSON.stringify([
      activity,
      locationId,
      blueprintTypeId,
      productTypeId ?? null,
      units,
      clone,
      basisValue,
      systemIndex ?? null,
      costMultiplier ?? null,
      facilityTaxRate ?? null,
      alphaTaxRate,
    ]);
    const cachedCost = costsByInputs.get(costKey);
    if (cachedCost) return { ...cachedCost, missing: [...cachedCost.missing] };
    const cost = calculateJobInstallCost({
      basisValue,
      systemIndex,
      costMultiplier,
      facilityTaxRate,
      alphaTaxRate,
    });
    cost.missing.push(...eiv.missing);
    costsByInputs.set(costKey, cost);
    return { ...cost, missing: [...cost.missing] };
  };
  for (const job of [...result.lists.manufacturingJobs, ...result.lists.reactionJobs]) {
    const installCosts = job.installs.map((install) =>
      costFor(
        job.locationId,
        job.activity,
        job.blueprint.blueprintTypeId,
        install.runs,
        install.characterId,
        job.productTypeId,
      ),
    );
    const remaining = Math.max(
      0,
      job.requiredRuns - job.installs.reduce((sum, install) => sum + install.runs, 0),
    );
    if (remaining > 0) {
      installCosts.push(
        costFor(
          job.locationId,
          job.activity,
          job.blueprint.blueprintTypeId,
          remaining,
          undefined,
          job.productTypeId,
        ),
      );
    }
    job.installCost = summarizeInstallCosts(installCosts);
    summaries.push(job.installCost);
  }
  for (const job of [...result.lists.bpcToCopy, ...result.lists.inventionJobs]) {
    const copying = "blueprintTypeId" in job;
    const activity = copying ? "copying" : "invention";
    const blueprintTypeId = copying ? job.blueprintTypeId : job.outputBlueprintTypeId;
    const runsPerUnit = copying ? job.licensedRunsPerCopy : 1;
    const installCosts = job.assignments.map((assignment) =>
      costFor(
        job.locationId,
        activity,
        blueprintTypeId,
        assignment.units * runsPerUnit,
        assignment.characterId,
      ),
    );
    const remaining = Math.max(
      0,
      (copying ? job.copies : job.attempts)
        - job.assignments.reduce((sum, assignment) => sum + assignment.units, 0),
    );
    if (remaining > 0) {
      installCosts.push(
        costFor(job.locationId, activity, blueprintTypeId, remaining * runsPerUnit),
      );
    }
    job.installCost = summarizeInstallCosts(installCosts);
    summaries.push(job.installCost);
  }
  for (const group of result.lists.reprocessingJobs) {
    for (const job of group.jobs) {
      const missing: string[] = [];
      let basis = 0;
      for (const output of job.yields) {
        const price = prices[String(output.typeId)];
        if (price === undefined || price === null) missing.push(`adjusted-price:${output.typeId}`);
        else basis += output.quantity * price;
      }
      const tax = facilities.get(job.locationId)?.taxRates.reprocessing;
      if (tax === undefined) missing.push("reprocessing-tax-rate");
      const total = missing.length === 0 && tax !== undefined ? basis * tax : null;
      job.installCost = {
        basisValue: missing.some((item) => item.startsWith("adjusted-price:")) ? null : basis,
        systemCharge: 0,
        facilityCharge: total,
        sccCharge: 0,
        alphaCharge: 0,
        total,
        missing,
      };
      summaries.push(job.installCost);
    }
  }
  const incompleteJobCount = summaries.filter((cost) => cost.total === null).length;
  result.valuation = {
    snapshot,
    taxPolicyVersion: industryTaxPolicy.version,
    totalInstallCost:
      incompleteJobCount === 0
        ? roundIsk(summaries.reduce((sum, cost) => sum + (cost.total ?? 0), 0))
        : null,
    incompleteJobCount,
    assumptions: [
      `Clone assumption for unassigned jobs: ${snapshot.cloneState}.`,
      "Installation fees are estimated per job by summing individually rounded install charges and a single remaining-work estimate, when needed.",
      "Reprocessing uses recovered output at adjusted prices; valuation and in-game rounding are provisional pending an in-game quote comparison.",
      "Market extrema are indicative unit prices, not quantity-executable quotes; BPC contract values are not market prices.",
    ],
  };
}
