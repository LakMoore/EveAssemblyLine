import { createHash } from "node:crypto";
import { settleBuying } from "./buying";
import { loadSimulationContext, type SimulationContext } from "./context";
import { buildDependencyGraph } from "./dependencyGraph";
import { simulationCalculationVersion } from "./etag";
import { simulateIndustryDemand, type IndustrySimulationResult } from "./industrySimulation";
import {
  projectSimulationLedger,
  quantityLedgerKey,
  simulationAccountKey,
  type SimulationSourceLot,
  type SimulationTransaction,
} from "./ledger";
import { settleReprocessing } from "./reprocessing";
import {
  scheduleSimulationJobs,
  unscheduledSimulationJobs,
  type SimulationScheduleResult,
} from "./scheduler";
import { allocateScheduledIndustryInputs } from "./scheduledAllocation";
import { normalizeSimulatorInventory, type SimulatorInventory } from "./sourceLots";
import { serializeStableSimulationRequest } from "./stableRequest";
import { valueSimulation } from "./valuation";
import type { RequestProfiler } from "@/lib/server/profiling";
import type {
  SimulationHaulTask,
  SimulationMaterialBalance,
  SimulationLedgerView,
  SimulationCopyJob,
  SimulationIndustryJob,
  SimulationInventionJob,
  SimulationReactionFormulaBalance,
  SimulationReactionFormulaLocationBucket,
  SimulationResultV2,
  SimulationResultWithDiagnostics,
  SimulationWarning,
  SimulationRequestV1,
  SimulationQuantityKind,
} from "./types";

/** Creates a stable content hash without retaining request data in the response. */
export function simulationInputHash(request: SimulationRequestV1): string {
  return createHash("sha256").update(serializeStableSimulationRequest(request)).digest("hex");
}

/** Resolves a localized SDE type name with a stable fallback. */
function typeName(
  context: SimulationContext,
  request: SimulationRequestV1,
  typeId: number,
): string {
  const names = context.types.get(typeId)?.name;
  return names?.[request.language ?? "en"] ?? names?.en ?? `Type ${typeId}`;
}

/**
 * Combines allocator lot transfers into one source/type/destination/owner haul requirement.
 *
 * @param tasks - Exact lot-level transfers produced during allocation.
 * @returns Stable presentation tasks with the job demands that compose each total.
 */
export function aggregateHaulingTasks(tasks: readonly SimulationHaulTask[]): SimulationHaulTask[] {
  const groupedTasks = new Map<string, SimulationHaulTask>();
  for (const task of tasks) {
    const key = [
      task.fromLocationId,
      task.typeId,
      task.toLocationId,
      task.ownerType ?? "",
      task.ownerId ?? "",
      task.horizon ?? "",
      task.purpose,
      task.blueprintKind ?? "",
    ].join(":");
    const existingTask = groupedTasks.get(key);
    if (!existingTask) {
      const { lotId, sourceLots, ...presentationTask } = task;
      groupedTasks.set(
        key,
        {
          ...presentationTask,
          transferId: `haul-group:${key}`,
          sourceLots: sourceLots ?? (lotId ? [{ lotId, quantity: task.quantity }] : []),
          demands: [...task.demands],
        },
      );
      continue;
    }
    existingTask.quantity += task.quantity;
    if (task.runsNeeded !== undefined) {
      existingTask.runsNeeded = (existingTask.runsNeeded ?? 0) + task.runsNeeded;
    }
    existingTask.demands.push(...task.demands);
    existingTask.sourceLots?.push(...(task.sourceLots ?? []));
    if (task.lotId) {
      const sourceLot = existingTask.sourceLots?.find((lot) => lot.lotId === task.lotId);
      if (sourceLot) sourceLot.quantity += task.quantity;
      else existingTask.sourceLots?.push({ lotId: task.lotId, quantity: task.quantity });
    }
  }
  return [...groupedTasks.values()]
    .map(({ sourceLots, ...task }) => ({
      ...task,
      ...(sourceLots?.length === 1
        ? { lotId: sourceLots[0].lotId }
        : { sourceLots: sourceLots?.sort((left, right) => left.lotId.localeCompare(right.lotId)) }),
      demands: task.demands.sort(
        (left, right) =>
          (left.jobId ?? "").localeCompare(right.jobId ?? "") || left.quantity - right.quantity,
      ),
    }))
    .sort(
      (left, right) =>
        left.fromLocationId - right.fromLocationId
        || left.typeId - right.typeId
        || left.toLocationId - right.toLocationId
        || (left.ownerType ?? "").localeCompare(right.ownerType ?? "")
        || (left.ownerId ?? 0) - (right.ownerId ?? 0)
        || left.purpose.localeCompare(right.purpose)
        || (left.horizon ?? "").localeCompare(right.horizon ?? "")
        || (left.blueprintKind ?? "").localeCompare(right.blueprintKind ?? ""),
    );
}

/** Posts visible or plan-used item and blueprint lots to their canonical ledgers. */
function sourceAvailabilityTransactions(
  inventory: SimulatorInventory,
  visibleLocationIds: ReadonlySet<number>,
  usedLotIds: ReadonlySet<string>,
  usedBlueprintAccountKeys: ReadonlySet<string>,
): SimulationTransaction[] {
  const blueprintLots = inventory.blueprintLots
    .filter((lot) => lot.kind === "bpc" && lot.runs > 0)
    .map((lot) => ({
      lotId: lot.lotId,
      typeId: lot.typeId,
      quantity: lot.runs,
      locationId: lot.locationId,
      ownerType: lot.ownerType,
      ownerId: lot.ownerId,
      horizon: lot.horizon,
      source: "asset" as const,
    }));
  const itemTransactions: SimulationTransaction[] = inventory.itemLots.flatMap((lot) => {
    if (
      lot.horizon !== "now"
      || lot.locationId === undefined
      || (!visibleLocationIds.has(lot.locationId) && !usedLotIds.has(lot.lotId))
    ) {
      return [];
    }
    return [
      {
        id: `availability:${lot.lotId}`,
        kind: "source-availability" as const,
        account: { locationId: lot.locationId, typeId: lot.typeId },
        lotId: lot.lotId,
        quantity: lot.quantity,
        horizon: "now" as const,
        source: lot.source === "market-order" ? ("market-order" as const) : ("asset" as const),
      },
    ];
  });
  const blueprintTransactions: SimulationTransaction[] = blueprintLots.flatMap((lot) => {
    if (
      lot.horizon !== "now"
      || lot.locationId === undefined
      || (
        !visibleLocationIds.has(lot.locationId)
        && !usedLotIds.has(lot.lotId)
        && !usedBlueprintAccountKeys.has(
          simulationAccountKey({ locationId: lot.locationId, typeId: lot.typeId }),
        )
      )
    ) {
      return [];
    }
    return [
      {
        id: `availability:${lot.lotId}`,
        kind: "source-availability" as const,
        account: { locationId: lot.locationId, typeId: lot.typeId },
        lotId: lot.lotId,
        quantity: lot.quantity,
        horizon: "now" as const,
        source: "asset" as const,
      },
    ];
  });
  return [...itemTransactions, ...blueprintTransactions];
}

/** Converts finite BPC lots into ledger source lots measured in available runs. */
function blueprintSourceLots(inventory: SimulatorInventory): SimulationSourceLot[] {
  return inventory.blueprintLots
    .filter((lot) => lot.kind === "bpc" && lot.runs > 0)
    .map((lot) => ({
      lotId: lot.lotId,
      typeId: lot.typeId,
      quantity: lot.runs,
      locationId: lot.locationId,
      ownerType: lot.ownerType,
      ownerId: lot.ownerId,
      quantityKind: "blueprint-run" as const,
      ...(lot.activity ? { activity: lot.activity } : {}),
    }));
}

/** Returns source lots that contributed to a plan demand or physical transfer. */
function usedSourceLotIds(transactions: readonly SimulationTransaction[]): ReadonlySet<string> {
  const lotIds = new Set<string>();
  for (const transaction of transactions) {
    if (transaction.kind === "source-reservation" || transaction.kind === "transfer-commitment") {
      lotIds.add(transaction.lotId);
    }
  }
  return lotIds;
}

/** Returns blueprint ledger accounts touched by plan-used BPC lots. */
function usedBlueprintAccountKeys(
  inventory: SimulatorInventory,
  usedLotIds: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    inventory.blueprintLots.flatMap((lot) => {
      if (lot.locationId === undefined || !usedLotIds.has(lot.lotId)) return [];
      return [simulationAccountKey({ locationId: lot.locationId, typeId: lot.typeId })];
    }),
  );
}

/** Returns accounts participating in the requested plan, excluding unrelated source availability. */
function connectedAccountKeys(transactions: readonly SimulationTransaction[]): ReadonlySet<string> {
  const keys = new Set<string>();
  const transactionQuantityKind = (transaction: SimulationTransaction): SimulationQuantityKind => {
    if (transaction.kind === "demand") return transaction.source.quantityKind ?? "item";
    if (transaction.kind === "transfer-commitment") return transaction.quantityKind ?? "item";
    if (transaction.kind === "production-commitment") {
      return transaction.quantityKind ?? "item";
    }
    if (
      transaction.kind === "blueprint-run-reservation"
      || transaction.kind === "blueprint-run-supply"
    ) return "blueprint-run";
    return "item";
  };
  for (const transaction of transactions) {
    if (transaction.kind === "source-availability") continue;
    const quantityKind = transactionQuantityKind(transaction);
    if (transaction.kind === "transfer-commitment") {
      keys.add(quantityLedgerKey(transaction.sourceAccount, quantityKind));
      keys.add(quantityLedgerKey(transaction.destinationAccount, quantityKind));
      continue;
    }
    keys.add(quantityLedgerKey(transaction.account, quantityKind));
    if ("destinationAccount" in transaction && transaction.destinationAccount) {
      keys.add(quantityLedgerKey(transaction.destinationAccount, quantityKind));
    }
  }
  return keys;
}

/** Returns physical locations configured for a stockpile or activity-specific facility assignment. */
function configuredLocationIds(request: SimulationRequestV1): ReadonlySet<number> {
  const locationIds = new Set<number>();
  for (const stockpile of request.stockpiles) {
    for (const locationId of Object.values(stockpile.locations)) {
      if (typeof locationId === "number" && Number.isSafeInteger(locationId)) {
        locationIds.add(locationId);
      }
    }
    for (const locationId of Object.values(stockpile.groupAssignments ?? {})) {
      if (typeof locationId === "number" && Number.isSafeInteger(locationId)) {
        locationIds.add(locationId);
      }
    }
  }
  return locationIds;
}

/** De-duplicates journal entries accumulated across mutable allocator phases. */
function uniqueTransactions(
  transactions: readonly SimulationTransaction[],
): SimulationTransaction[] {
  const byId = new Map<string, SimulationTransaction>();
  for (const transaction of transactions) byId.set(transaction.id, transaction);
  return [...byId.values()];
}

/** Sorts canonical material balances into stable location ledgers. */
function ledgerViews(
  balances: ReadonlyMap<string, SimulationMaterialBalance>,
): SimulationLedgerView[] {
  const views = new Map<string, SimulationLedgerView>();
  for (const balance of balances.values()) {
    const ledgerId = `location:${balance.locationId}`;
    const view = views.get(ledgerId) ?? {
      ledgerId,
      locationId: balance.locationId,
      balances: [],
    };
    view.balances.push(balance);
    views.set(ledgerId, view);
  }
  return [...views.values()]
    .map((view) => ({
      ...view,
      balances: view.balances.sort((left, right) => left.typeId - right.typeId),
    }))
    .sort(
      (left, right) =>
        left.locationId - right.locationId || left.ledgerId.localeCompare(right.ledgerId),
    );
}

/** Selects non-empty balances for one direct presentation list. */
function presentationItems(
  ledgers: readonly SimulationLedgerView[],
  connectedKeys: ReadonlySet<string>,
  kind: "plan" | "surplus",
): SimulationResultV2["lists"]["planItems"] {
  const itemsByLocation = new Map<
    number,
    SimulationResultV2["lists"]["planItems"][number]["items"]
  >();
  for (const ledger of ledgers) {
    const items = ledger.balances.filter((balance) => {
      const connected = connectedKeys.has(quantityLedgerKey(balance, balance.quantityKind));
      if (kind === "plan") {
        return (
          connected
          && (
            balance.requiredNow > 0
            || balance.reserved > 0
            || balance.availableNow > 0
            || balance.availableFromSellOrders > 0
            || balance.availableFromHauling > 0
            || balance.inFlightQuantity > 0
            || balance.availableFromProduction > 0
            || balance.availableFromCopying > 0
            || balance.availableFromInvention > 0
            || balance.availableFromReprocessing > 0
            || balance.transferredOut > 0
          )
        );
      }
      return !connected && balance.surplus > 0;
    });
    if (items.length === 0) continue;
    const locationItems = itemsByLocation.get(ledger.locationId) ?? [];
    locationItems.push(...items);
    itemsByLocation.set(ledger.locationId, locationItems);
  }
  return [...itemsByLocation.entries()]
    .map(([locationId, items]) => ({
      locationId,
      items: items.sort((left, right) => left.typeId - right.typeId),
    }))
    .sort((left, right) => left.locationId - right.locationId);
}

/** Builds location-scoped reaction-formula counts and run demand for the Plan tab. */
function reactionFormulaBalances(
  inventory: SimulatorInventory,
  reactionJobs: readonly SimulationIndustryJob[],
): SimulationReactionFormulaLocationBucket[] {
  const formulaKey = (locationId: number, typeId: number) => `${locationId}:${typeId}`;
  const formulasByLocationAndType = new Map<
    string,
    {
      typeId: number;
      typeName: string;
      ownedQuantity: number;
      availableQuantity: number;
      inUseQuantity: number;
    }
  >();
  const formulaNamesByType = new Map<number, string>();
  for (const formula of inventory.blueprintLots) {
    if (formula.kind !== "formula") continue;
    formulaNamesByType.set(formula.typeId, formula.name);
    if (formula.locationId === undefined) continue;
    const key = formulaKey(formula.locationId, formula.typeId);
    const existing = formulasByLocationAndType.get(key) ?? {
      typeId: formula.typeId,
      typeName: formula.name,
      ownedQuantity: 0,
      availableQuantity: 0,
      inUseQuantity: 0,
    };
    existing.ownedQuantity += 1;
    if (formula.inUse) existing.inUseQuantity += 1;
    else existing.availableQuantity += 1;
    formulasByLocationAndType.set(key, existing);
  }

  const demandByLocationAndType = new Map<string, SimulationReactionFormulaBalance>();
  for (const job of reactionJobs) {
    const key = formulaKey(job.locationId, job.blueprint.blueprintTypeId);
    const existing = demandByLocationAndType.get(key);
    const formula = formulasByLocationAndType.get(
      formulaKey(job.locationId, job.blueprint.blueprintTypeId),
    );
    const balance = existing ?? {
      typeId: job.blueprint.blueprintTypeId,
      typeName:
        formula?.typeName
        ?? formulaNamesByType.get(job.blueprint.blueprintTypeId)
        ?? `Type ${job.blueprint.blueprintTypeId}`,
      locationId: job.locationId,
      ownedQuantity: formula?.ownedQuantity ?? 0,
      availableQuantity: formula?.availableQuantity ?? 0,
      inUseQuantity: formula?.inUseQuantity ?? 0,
      requiredRuns: 0,
      demandSources: [],
    };
    balance.requiredRuns += job.requiredRuns;
    for (const contribution of job.demandContributions) {
      balance.demandSources.push({
        jobId: job.jobId,
        stockpileId: contribution.stockpileId,
        productTypeId: job.productTypeId,
        productName: job.productName,
        quantity: contribution.quantity,
      });
    }
    demandByLocationAndType.set(key, balance);
  }

  const buckets = new Map<number, SimulationReactionFormulaBalance[]>();
  for (const item of demandByLocationAndType.values()) {
    const items = buckets.get(item.locationId) ?? [];
    items.push(item);
    buckets.set(item.locationId, items);
  }
  return [...buckets.entries()]
    .map(([locationId, items]) => ({
      locationId,
      items: items.sort((left, right) => left.typeId - right.typeId),
    }))
    .sort((left, right) => left.locationId - right.locationId);
}

type SimulationInputJob = SimulationIndustryJob | SimulationInventionJob | SimulationCopyJob;

/** Measures a synchronous simulator phase when development profiling is enabled. */
function measureSyncProfiled<T>(
  profiler: RequestProfiler | undefined,
  section: string,
  operation: () => T,
): T {
  profiler?.start(section);
  try {
    return operation();
  }
  finally {
    profiler?.end(section);
  }
}

/** Measures an asynchronous simulator phase when development profiling is enabled. */
function measureAsyncProfiled<T>(
  profiler: RequestProfiler | undefined,
  section: string,
  operation: () => T | PromiseLike<T>,
): Promise<T> {
  if (!profiler) return Promise.resolve(operation());
  return profiler.measure(section, async () => operation());
}

/** Adds simulated completion offsets to reservations for scheduled upstream jobs. */
function annotateUpstreamReservations(
  jobs: readonly SimulationIndustryJob[],
  producingJobs: readonly SimulationIndustryJob[],
  generatedAt: string,
): SimulationIndustryJob[] {
  const jobsById = new Map(producingJobs.map((job) => [job.jobId, job]));
  const generatedAtMilliseconds = Date.parse(generatedAt);
  return jobs.map((job) => ({
    ...job,
    inputs: job.inputs.map((input) => ({
      ...input,
      upstreamReservations: input.upstreamReservations?.map((reservation) => {
        if (
          typeof reservation.sourceJobId !== "string"
          || reservation.sourceCompletionOffsetSeconds !== undefined
        ) return reservation;
        const producingJob = jobsById.get(reservation.sourceJobId);
        const endOffsetSeconds = producingJob?.installs.reduce<number | undefined>(
          (latestEnd, install) =>
            latestEnd === undefined
              ? install.endOffsetSeconds
              : Math.max(latestEnd, install.endOffsetSeconds),
          undefined,
        );
        return endOffsetSeconds === undefined
          ? reservation
          : {
              ...reservation,
              sourceCompletionAt: new Date(
                generatedAtMilliseconds + endOffsetSeconds * 1000,
              ).toISOString(),
            };
      }),
    })),
  }));
}

/** Adds settled Buy-tab quantities to the job inputs that require them. */
function annotatePurchaseQuantities<T extends SimulationInputJob>(
  jobs: readonly T[],
  purchases: SimulationResultV2["lists"]["materialsToBuy"],
): T[] {
  const quantitiesByJobAndType = new Map<string, number>();
  for (const purchase of purchases) {
    for (const destination of purchase.destinations) {
      if (!destination.demandingJobId) continue;
      const key = `${destination.demandingJobId}:${purchase.typeId}`;
      quantitiesByJobAndType.set(
        key,
        (quantitiesByJobAndType.get(key) ?? 0) + destination.quantity,
      );
    }
  }
  return jobs.map((job) => ({
    ...job,
    inputs: job.inputs.map((input) => {
      const purchaseQuantity = quantitiesByJobAndType.get(`${job.jobId}:${input.typeId}`);
      return purchaseQuantity && purchaseQuantity > 0 ? { ...input, purchaseQuantity } : input;
    }),
  }));
}

/** Builds the presentation lists from settled domain facts. */
function assembleLists(
  request: SimulationRequestV1,
  inventory: SimulatorInventory,
  industry: IndustrySimulationResult,
  schedules: SimulationScheduleResult,
  reprocessing: ReturnType<typeof settleReprocessing>,
  buying: ReturnType<typeof settleBuying>,
  ledgers: readonly SimulationLedgerView[],
  connectedKeys: ReadonlySet<string>,
  warnings: SimulationWarning[],
): SimulationResultV2["lists"] {
  const lists: SimulationResultV2["lists"] = {
    warnings,
    planItems: presentationItems(ledgers, connectedKeys, "plan"),
    reactionFormulas: reactionFormulaBalances(inventory, schedules.reactionJobs),
    materialsToBuy: buying.materials,
    bpoToBuy: buying.blueprints,
    reprocessingJobs: reprocessing.groups,
    bpcToCopy: schedules.copyJobs,
    inventionJobs: schedules.inventionJobs,
    reactionJobs: schedules.reactionJobs,
    manufacturingJobs: schedules.manufacturingJobs,
    haulingTasks: aggregateHaulingTasks(
      industry.allocator.haulingTasks.filter((task) => task.purpose !== "completion"),
    ),
    skillsRequired: industry.skillsRequired,
  };
  if (request.simulation.simulateSurplus) {
    lists.surplusItems = presentationItems(ledgers, connectedKeys, "surplus");
  }
  return lists;
}

/** Executes one deterministic, cached-SDE-only industry simulation. */
export async function simulateIndustry(
  request: SimulationRequestV1,
  profiler?: RequestProfiler,
  normalizedInputHash?: string,
): Promise<SimulationResultWithDiagnostics> {
  const generatedAt = new Date().toISOString();
  const context = await measureAsyncProfiled(profiler, "load-context", loadSimulationContext);
  const graph = measureSyncProfiled(
    profiler,
    "build-dependency-graph",
    () =>
      buildDependencyGraph(
        request.stockpiles.flatMap((stockpile) => stockpile.items.map((item) => item.typeId)),
        context,
        {
          buildBlacklist: new Set(request.settings.buildBlacklist),
          buyBlacklist: new Set(request.settings.buyBlacklist),
          maxNodes: request.simulation.policy.maxGraphNodes,
          maxDepth: request.simulation.policy.maxGraphDepth,
        },
      ),
  );
  const inventory = await measureAsyncProfiled(
    profiler,
    "normalize-inventory",
    () => normalizeSimulatorInventory(request, context, profiler),
  );
  const sourceLots: SimulationSourceLot[] = [
    ...inventory.itemLots,
    ...blueprintSourceLots(inventory),
  ];
  const industry = measureSyncProfiled(
    profiler,
    "simulate-industry-demand",
    () => simulateIndustryDemand(request, context, inventory, graph, profiler),
  );
  const schedulingEnabled = request.simulation.schedulingEnabled !== false;
  if (schedulingEnabled) {
    measureSyncProfiled(
      profiler,
      "allocate-scheduled-inputs",
      () => {
        allocateScheduledIndustryInputs(request, industry, inventory);
      },
    );
  }
  const schedules = measureSyncProfiled(
    profiler,
    "schedule-industry-jobs",
    () =>
      schedulingEnabled
        ? scheduleSimulationJobs(
            industry.manufacturingJobs,
            industry.reactionJobs,
            industry.inventionJobs,
            industry.copyJobs,
            request.simulation.characters,
            new Map(
              (request.facilityProfiles ?? []).map(({ locationId, systemId }) => [
                locationId,
                systemId,
              ]),
            ),
            {
              manufacturing: request.skillTimeMultipliers?.manufacturing ?? 1,
              reactions: request.skillTimeMultipliers?.reactions ?? 1,
            },
            industry.jobSkillRequirements,
            request.simulation.maxReactionJobDurationHours,
            request.simulation.slots,
          )
        : unscheduledSimulationJobs(
            industry.manufacturingJobs,
            industry.reactionJobs,
            industry.inventionJobs,
            industry.copyJobs,
          ),
  );
  const producingJobs = [...schedules.manufacturingJobs, ...schedules.reactionJobs];
  const jobDepthsById = new Map(
    [...producingJobs, ...schedules.inventionJobs, ...schedules.copyJobs].map((job) => [
      job.jobId,
      job.depth,
    ]),
  );
  const reprocessing = measureSyncProfiled(
    profiler,
    "settle-reprocessing",
    () => settleReprocessing(request, context, inventory, industry, jobDepthsById, profiler),
  );
  const buying = measureSyncProfiled(
    profiler,
    "settle-buying",
    () => settleBuying(request, context, industry, reprocessing.remainingDemands),
  );
  const annotatedSchedules = measureSyncProfiled(
    profiler,
    "annotate-schedules",
    (): SimulationScheduleResult => ({
      ...schedules,
      manufacturingJobs: annotatePurchaseQuantities(
        annotateUpstreamReservations(schedules.manufacturingJobs, producingJobs, generatedAt),
        buying.materials,
      ),
      reactionJobs: annotatePurchaseQuantities(
        annotateUpstreamReservations(schedules.reactionJobs, producingJobs, generatedAt),
        buying.materials,
      ),
      inventionJobs: annotatePurchaseQuantities(schedules.inventionJobs, buying.materials),
      copyJobs: annotatePurchaseQuantities(schedules.copyJobs, buying.materials),
    }),
  );
  const baseTransactions = measureSyncProfiled(
    profiler,
    "collect-transactions",
    () =>
      uniqueTransactions([
        ...industry.transactions,
        ...industry.allocator.transactions,
        ...reprocessing.transactions,
        ...buying.transactions,
      ]),
  );
  const visibleLocationIds = configuredLocationIds(request);
  const usedLotIds = usedSourceLotIds(baseTransactions);
  const planUsedBlueprintAccountKeys = usedBlueprintAccountKeys(inventory, usedLotIds);
  const transactions = uniqueTransactions([
    ...baseTransactions,
    ...sourceAvailabilityTransactions(
      inventory,
      visibleLocationIds,
      usedLotIds,
      planUsedBlueprintAccountKeys,
    ),
  ]);
  const ledgerSourceLots = sourceLots.filter(
    (lot) =>
      lot.locationId !== undefined
      && (
        visibleLocationIds.has(lot.locationId)
        || usedLotIds.has(lot.lotId)
        || (
          lot.quantityKind === "blueprint-run"
          && planUsedBlueprintAccountKeys.has(
            simulationAccountKey({ locationId: lot.locationId, typeId: lot.typeId }),
          )
        )
      ),
  );
  const { names, volumes } = measureSyncProfiled(
    profiler,
    "build-type-indexes",
    () => ({
      names: new Map(
        [...context.types].map(([typeId]) => [typeId, typeName(context, request, typeId)]),
      ),
      volumes: new Map(
        [...context.types].map(([typeId, type]) => [
          typeId,
          type.packagedVolume ?? type.volume ?? 0,
        ]),
      ),
    }),
  );
  const projection = measureSyncProfiled(
    profiler,
    "project-ledger",
    () => projectSimulationLedger(ledgerSourceLots, transactions, names, volumes),
  );
  const { connectedKeys, ledgers } = measureSyncProfiled(
    profiler,
    "prepare-ledgers",
    () => ({
      connectedKeys: connectedAccountKeys(transactions),
      ledgers: ledgerViews(projection.balances),
    }),
  );
  const invariantWarnings: SimulationWarning[] = projection.invariantViolations.map((message) => ({
    code: "invariant-violation",
    message,
  }));
  const warnings = [
    ...industry.warnings,
    ...schedules.warnings,
    ...reprocessing.warnings,
    ...buying.warnings,
    ...invariantWarnings,
  ];
  const lists = measureSyncProfiled(
    profiler,
    "assemble-lists",
    () =>
      assembleLists(
        request,
        inventory,
        industry,
        annotatedSchedules,
        reprocessing,
        buying,
        ledgers,
        connectedKeys,
        warnings,
      ),
  );
  const resultInputHash =
    normalizedInputHash
    ?? measureSyncProfiled(profiler, "hash-input", () => simulationInputHash(request));
  const result: SimulationResultWithDiagnostics = {
    metadata: {
      simulatorVersion: simulationCalculationVersion,
      policyVersion: 1,
      generatedAt,
      sdeRevision: context.sdeRevision,
      normalizedInputHash: resultInputHash,
      schedulingEnabled,
      warningCount: warnings.length,
      invariantViolationCount: projection.invariantViolations.length,
      unresolvedAssetCount: inventory.unresolvedLotCount,
    },
    scheduleSlots: schedulingEnabled ? request.simulation.slots : [],
    lists,
    ledgers,
  };
  measureSyncProfiled(
    profiler,
    "value-simulation",
    () => {
      valueSimulation(result, request, context);
      if (request.valuation) {
        const { valuation: _valuation, ...planningInput } = request;
        result.metadata.planningInputHash = simulationInputHash(planningInput);
      }
    },
  );
  return result;
}
