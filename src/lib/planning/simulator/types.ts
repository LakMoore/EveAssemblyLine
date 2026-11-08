import type {
  PlanBuildItem,
  PlanFacilityProfile,
  IndustryJobStatus,
  PlanStockpile,
  StockItem,
  StockOwnerType,
} from "@/lib/planning/types";
import type { SdeLanguage } from "@/lib/reference/languages";
import type { simulationCalculationVersion } from "./etag";
import type { ValuationSnapshot, ValuationSettings } from "./valuationSnapshot";

/** Sanitized provenance needed to model an already-installed industry output. */
export interface SimulationIndustryOutputMarker {
  activity: "manufacturing" | "reaction" | "copying" | "invention";
  state: "active" | "paused" | "available" | "excluded";
  sourceJobId?: number;
  completionAt?: string;
}

/** Unit represented by a simulator quantity. Blueprint quantities are run counts. */
export type SimulationQuantityKind = "item" | "blueprint-run";

/** Asset fields required by simulation; display metadata is resolved from SDE context. */
export type SimulationAsset = Omit<
  StockItem,
  | "assembledVolume"
  | "assemblyLineGroup"
  | "category"
  | "name"
  | "packagedVolume"
  | "sourceSystemName"
  | "blueprintType"
  | "sourceLocationKind"
  | "marketOrderIssuerId"
  | "inBuild"
  | "jobId"
  | "industryJobStatus"
  | "industryJobEndDate"
  | "activityName"
  | "locationFlag"
  | "isContainedByShip"
  | "techLevel"
  | "isCargoContainer"
  | "isPackaged"
  | "isShip"
> & {
  industryOutput?: SimulationIndustryOutputMarker;
};

export type CategorizedSimulationItem = {
  typeId: number;
  quantity: number;
  locationId: number;
  rootLocationId: number;
};

export type CategorizedSimulationBlueprint = CategorizedSimulationItem & {
  itemId?: number;
  type: "bpc" | "bpo";
  runs: number;
  me?: number;
  te?: number;
};

export type CategorizedSimulationIndustry = CategorizedSimulationItem & {
  jobId: number;
  blueprintId?: number;
  runs: number;
  activity: string;
  status?: IndustryJobStatus;
  blueprintTypeId?: number;
  blueprintRunsAtInstall?: number;
  licensedRuns?: number;
  installedRuns?: number;
};

export type CategorizedSimulationAssets = {
  items: CategorizedSimulationItem[];
  blueprints: CategorizedSimulationBlueprint[];
  industry: CategorizedSimulationIndustry[];
  market: CategorizedSimulationItem[];
};

/** Activity kinds represented by simulator ledgers and schedules. */
export type SimulationActivity =
  | "manufacturing"
  | "reaction"
  | "copying"
  | "invention"
  | "reprocessing"
  | "stock"
  | "surplus";

/** Availability horizons used to prevent projected stock from becoming physical stock. */
export type SupplyHorizon = "now" | "after-hauling" | "after-upstream" | "after-purchase";

/** Industry activity recorded on a currently active character job. */
export type SimulationInFlightJobActivity =
  | "manufacturing"
  | "reaction"
  | "time-research"
  | "material-research"
  | "copying"
  | "invention";

/** Activity pool for one authoritative simulator slot. */
export type SimulationSlotActivity = "manufacturing" | "reaction" | "science";

/** Client-authoritative character slot and its next available simulation offset. */
export interface SimulationSlot {
  slotKey: string;
  activity: SimulationSlotActivity;
  characterId: number;
  systemId: number;
  slotIndex: number;
  availableAtSeconds: number;
  installedJobId?: number;
}

/** Scheduling-only view of an active industry job; it contributes no simulator inventory. */
export interface SimulationInFlightJob {
  jobId: number;
  activity: SimulationInFlightJobActivity;
  remainingSeconds: number;
  slotIndex: number;
}

/** Per-character capacity and skill snapshot supplied by the client. */
export interface SimulationCharacterProfile {
  characterId: number;
  systemId: number;
  /** Legacy test/profile fields; the request schema excludes these in favor of simulation.slots. */
  freeSlots?: {
    manufacturing: number;
    reactions: number;
    science: number;
  };
  /** @deprecated Active slot timing is carried by SimulationOptionsV1.slots. */
  inFlightJobs?: SimulationInFlightJob[];
  timeMultipliers: {
    manufacturing: number;
    reactions: number;
    copying: number;
    invention: number;
  };
  skillLevels: Record<string, number>;
}

/** Location-specific science activity modifiers absent from the legacy request. */
export interface SimulationScienceProfile {
  locationId: number;
  copyingDurationMultiplier: number;
  copyingMaterialMultiplier: number;
  inventionDurationMultiplier: number;
  inventionMaterialMultiplier: number;
}

/** Identifies whether a supply claim protects activity inputs from stockpile allocation. */
export type SimulationAllocationPurpose = "activity-input" | "stockpile-demand";

/** Facility location metadata needed to prioritize same-system stockpile hauls. */
export type SimulationFacilityProfile = PlanFacilityProfile & { systemId: number };

/** Versioned policy controls for deterministic simulation. */
export interface SimulationPolicyV1 {
  fallbackInventionSkillLevel: number;
  decryptorTypeIdByProductBlueprintTypeId: Record<string, number>;
  maxGraphNodes: number;
  maxGraphDepth: number;
}

/** Additive controls for the versioned simulator request. */
export interface SimulationOptionsV1 {
  version: 1;
  /** Disable character-slot allocation without disabling demand and inventory simulation. */
  schedulingEnabled?: boolean;
  simulateSurplus: boolean;
  blockInterStockpileHauling: boolean;
  maxReactionJobDurationHours: number;
  characters: SimulationCharacterProfile[];
  slots: SimulationSlot[];
  scienceProfiles: SimulationScienceProfile[];
  policy: SimulationPolicyV1;
}

/** Haul route omitted from the versioned simulation request. */
export interface SimulationHaulExclusion {
  typeId: number;
  fromLocationId: number;
  toLocationId: number;
}

/** Request accepted by the versioned simulator endpoint. */
export interface SimulationRequestV1 {
  valuation?: ValuationSnapshot;
  valuationSettings?: ValuationSettings;
  language?: SdeLanguage;
  stockpiles: Array<Omit<PlanStockpile, "items"> & { items: PlanBuildItem[] }>;
  assets?: SimulationAsset[] | CategorizedSimulationAssets;
  reprocessingEfficiencies?: Record<string, number>;
  facilityTimeMultipliers?: { manufacturing: number; reactions: number };
  facilityProfiles?: SimulationFacilityProfile[];
  haulExclusions?: SimulationHaulExclusion[];
  skillTimeMultipliers?: { manufacturing: number; reactions: number };
  settings: {
    includeCorporationAssets: boolean;
    buildBlacklist: number[];
    buyBlacklist: number[];
    fallbackT1Me?: number;
    fallbackT1Te?: number;
    fallbackT2OrT3Me?: number;
    fallbackT2OrT3Te?: number;
  };
  simulation: SimulationOptionsV1;
}

/** Stable local-versus-future provenance for one planned material requirement. */
export interface SimulationDemandSource {
  demandId: string;
  stockpileId: string;
  materialTypeId: number;
  productTypeId: number;
  productQuantity: number;
  plannedQuantity: number;
  requiredNow: number;
  reserved: number;
  destinationLocationId: number;
  activity: Exclude<SimulationActivity, "surplus">;
  quantityKind?: SimulationQuantityKind;
  demandingJobId?: string;
}

/** Presentation-ready balance for one material type at one physical location. */
export interface SimulationMaterialBalance {
  typeId: number;
  typeName: string;
  unitVolume: number;
  locationId: number;
  quantityKind: SimulationQuantityKind;
  requiredNow: number;
  reserved: number;
  futureDemand: number;
  futureSupply: number;
  availableNow: number;
  availableFromSellOrders: number;
  availableFromHauling: number;
  inFlightQuantity: number;
  availableFromProduction: number;
  activityType?: "manufacturing" | "reaction" | "copying" | "invention";
  availableFromCopying: number;
  availableFromInvention: number;
  availableFromReprocessing: number;
  availableFromMarket: number;
  transferredOut: number;
  unsatisfied: number;
  surplus: number;
  demandSources: SimulationDemandSource[];
}

/** Location bucket containing simulator material rows for direct presentation. */
export interface SimulationMaterialLocationBucket {
  locationId: number;
  items: SimulationMaterialBalance[];
}

/** Demand and physical formula counts for one reaction location. */
export interface SimulationReactionFormulaBalance {
  typeId: number;
  typeName: string;
  locationId: number;
  ownedQuantity: number;
  availableQuantity: number;
  inUseQuantity: number;
  requiredRuns: number;
  demandSources: SimulationReactionFormulaDemandSource[];
}

/** Product quantity from one stockpile that contributes to a location's formula demand. */
export interface SimulationReactionFormulaDemandSource {
  jobId: string;
  stockpileId: string;
  productTypeId: number;
  productName: string;
  quantity: number;
}

/** Location bucket containing reaction-formula demand and counts. */
export interface SimulationReactionFormulaLocationBucket {
  locationId: number;
  items: SimulationReactionFormulaBalance[];
}

/** Identifies the upstream activity and quantity reserved for an input. */
export type SimulationUpstreamSupplyState = "in-production" | "paused" | "planned";

/** Identifies the upstream activity, quantity, and execution state reserved for an input. */
export interface SimulationUpstreamReservation {
  activity: "manufacturing" | "reaction" | "copying" | "invention";
  quantity: number;
  state: SimulationUpstreamSupplyState;
  sourceJobId?: number | string;
  sourceOutputQuantity?: number;
  sourceCompletionAt?: string;
  sourceCompletionOffsetSeconds?: number;
}

/** Exact material requirement and availability for an industry allocation. */
export interface SimulationJobInput {
  typeId: number;
  typeName: string;
  quantityKind?: SimulationQuantityKind;
  quantityPerRun?: number;
  requiredQuantity: number;
  availableNow: number;
  availableFromHauling: number;
  availableAfterUpstream: number;
  unsatisfiedQuantity: number;
  upstreamReservations?: readonly SimulationUpstreamReservation[];
  purchaseQuantity?: number;
}

/** Blueprint or reaction formula selected for an industry allocation. */
export interface SimulationBlueprintAllocation {
  blueprintTypeId: number;
  blueprintItemId?: number;
  blueprintKind: "bpo" | "bpc" | "formula" | "fallback";
  sourceLocationId?: number;
  horizon?: SupplyHorizon;
  runs: number;
  materialEfficiency: number;
  timeEfficiency: number;
}

/** One install assigned to a character slot. */
export interface SimulationInstall {
  installId: string;
  slotKey: string;
  characterId: number;
  slotIndex: number;
  runs: number;
  startOffsetSeconds: number;
  endOffsetSeconds: number;
  durationSeconds: number;
  readiness: SupplyHorizon;
  inputs: SimulationJobInput[];
}

/** Fully calculated manufacturing or reaction job row. */
export interface SimulationIndustryJob {
  installCost?: SimulationJobCostSummary;
  jobId: string;
  /** Dependency depth from a root demand, shared by matching product/location jobs. */
  depth: number;
  activity: "manufacturing" | "reaction";
  noTimingReason?: string;
  locationId: number;
  productTypeId: number;
  productName: string;
  blueprint: SimulationBlueprintAllocation;
  outputPerRun: number;
  requiredRuns: number;
  readyNowRuns: number;
  readyAfterHaulingRuns: number;
  readyAfterUpstreamRuns: number;
  blockedRuns: number;
  unscheduledRuns: number;
  materialMultiplier: number;
  timeMultiplier: number;
  durationPerRunSeconds: number;
  inputs: SimulationJobInput[];
  installs: SimulationInstall[];
  demandSources: SimulationDemandSource[];
  demandContributions: SimulationIndustryDemandContribution[];
}

/** One stockpile's product quantity contribution to a shared industry activity. */
export interface SimulationIndustryDemandContribution {
  demandId: string;
  stockpileId: string;
  destinationLocationId: number;
  quantity: number;
}
/** Fully calculated invention work required for an output blueprint. */
export interface SimulationInventionJob {
  installCost?: SimulationJobCostSummary;
  jobId: string;
  depth: number;
  noTimingReason?: string;
  stockpileId: string;
  locationId: number;
  sourceBlueprintTypeId: number;
  outputBlueprintTypeId: number;
  attempts: number;
  successProbability: number;
  runsPerSuccess: number;
  requiredOutputRuns: number;
  targetSuccessProbability: number;
  expectedOutputCopies: number;
  expectedOutputRuns: number;
  materialEfficiency: number;
  timeEfficiency: number;
  decryptorTypeId?: number;
  skillSource: "request" | "fallback-level-3";
  durationSeconds: number;
  inputs: SimulationJobInput[];
  assignments: SimulationScienceAssignment[];
  unscheduledAttempts: number;
}

/** Fully calculated copying work required for downstream blueprint runs. */
export interface SimulationCopyJob {
  installCost?: SimulationJobCostSummary;
  jobId: string;
  depth: number;
  noTimingReason?: string;
  stockpileId: string;
  locationId: number;
  blueprintTypeId: number;
  sourceBlueprintItemId?: number;
  sourceBlueprintLocationId?: number;
  copies: number;
  licensedRunsPerCopy: number;
  totalLicensedRuns: number;
  durationSeconds: number;
  inputs: SimulationJobInput[];
  assignments: SimulationScienceAssignment[];
  unscheduledCopies: number;
}

/** One copying or invention job assigned to a character science slot. */
export interface SimulationScienceAssignment {
  assignmentId: string;
  slotKey: string;
  characterId: number;
  slotIndex: number;
  units: number;
  startOffsetSeconds: number;
  endOffsetSeconds: number;
  durationSeconds: number;
  readiness?: SupplyHorizon;
}

/** Selected reprocessing source and all resulting material yields. */
export interface SimulationReprocessingJob {
  installCost?: SimulationJobCostSummary;
  jobId: string;
  depth: number;
  stockpileId: string;
  locationId: number;
  sourceLotId?: string;
  sourceTypeId: number;
  sourceTypeName: string;
  sourceQuantity: number;
  portionCount: number;
  efficiency: number;
  state: "local" | "after-hauling" | "after-purchase";
  yields: Array<{ typeId: number; typeName: string; quantity: number; allocatedQuantity: number }>;
}

/** Aggregated reprocessing source quantities for one location and source type. */
export interface SimulationReprocessingJobGroup {
  groupKey: string;
  locationId: number;
  sourceTypeId: number;
  sourceTypeName: string;
  jobs: SimulationReprocessingJob[];
  quantities: {
    totalSourceQuantity: number;
    immediateSourceQuantity: number;
    afterHaulingSourceQuantity: number;
    afterPurchaseSourceQuantity: number;
  };
}

/** One job's contribution to an aggregated haul task. */
export interface SimulationHaulDemand {
  jobId?: string;
  quantity: number;
}

/** Physical source lot contribution to one presentation haul. */
export interface SimulationHaulSourceLot {
  lotId: string;
  quantity: number;
}

/** Physical haul requirement aggregated by source, type, destination, and owner. */
export interface SimulationHaulTask {
  transferId: string;
  lotId?: string;
  sourceLots?: SimulationHaulSourceLot[];
  typeId: number;
  typeName: string;
  blueprintKind?: "bpo" | "bpc" | "formula";
  horizon?: "now" | "after-hauling" | "after-upstream";
  quantity: number;
  runsNeeded?: number;
  unitVolume: number;
  fromLocationId: number;
  toLocationId: number;
  ownerType?: StockOwnerType;
  ownerId?: number;
  purpose: "industry-input" | "stockpile-demand" | "completion" | "reprocessing-input";
  demands: SimulationHaulDemand[];
}

/** One destination contribution retained under an aggregated purchase row. */
export interface SimulationPurchaseDestination {
  stockpileId: string;
  locationId: number;
  quantity: number;
  demandingJobId?: string;
  purpose: "material" | "blueprint" | "reprocessing-input";
}

/** Locationless aggregate purchase with complete destination provenance. */
export interface SimulationPurchase {
  typeId: number;
  typeName: string;
  unitVolume: number;
  quantity: number;
  destinations: SimulationPurchaseDestination[];
}

/** Skill requirement with the jobs that introduced it. */
export interface SimulationSkillRequirement {
  skillId: number;
  name: string;
  requiredLevel: number;
  jobIds: string[];
}

/** Exact SDE skill level required by one scheduled activity job. */
export interface SimulationJobSkillRequirement {
  jobId: string;
  skillId: number;
  requiredLevel: number;
}

/** Typed non-fatal simulation diagnostic. */
export interface SimulationJobCostSummary {
  basisValue: number | null;
  systemCharge: number | null;
  facilityCharge: number | null;
  sccCharge: number | null;
  alphaCharge: number | null;
  total: number | null;
  missing: string[];
}

/** Normalized financial report; it never changes the quantity ledger or buying decisions. */
export interface SimulationValuation {
  snapshot: ValuationSnapshot;
  taxPolicyVersion: string;
  totalInstallCost: number | null;
  incompleteJobCount: number;
  assumptions: string[];
}

/** Typed non-fatal simulation diagnostic. */
export interface SimulationWarning {
  code:
    | "cycle-detected"
    | "graph-limit-exceeded"
    | "missing-sde-data"
    | "missing-blueprint"
    | "missing-facility"
    | "missing-capacity"
    | "fallback-blueprint"
    | "fallback-invention-skills"
    | "unresolved-asset"
    | "blocked-by-policy"
    | "invariant-violation";
  message: string;
  typeId?: number;
  locationId?: number;
  jobId?: string;
}

/** Auditable summary of one location's canonical material ledger. */
export interface SimulationLedgerView {
  ledgerId: string;
  locationId: number;
  balances: SimulationMaterialBalance[];
}

/** Versioned native simulator result; all rows are ready for direct presentation. */
export interface SimulationResultV2 {
  valuation?: SimulationValuation;
  metadata: {
    simulationId?: string;
    simulatorVersion: typeof simulationCalculationVersion;
    policyVersion: 1;
    generatedAt: string;
    sdeRevision: string;
    normalizedInputHash: string;
    planningInputHash?: string;
    valuationError?: string;
    /** Absent on older saved results, which always attempted scheduling. */
    schedulingEnabled?: boolean;
    warningCount: number;
    invariantViolationCount: number;
    unresolvedAssetCount: number;
  };
  /** Exact client slot map used to seed the schedule and draw occupied tracks. */
  scheduleSlots: SimulationSlot[];
  lists: {
    warnings: SimulationWarning[];
    planItems: SimulationMaterialLocationBucket[];
    reactionFormulas?: SimulationReactionFormulaLocationBucket[];
    surplusItems?: SimulationMaterialLocationBucket[];
    haulingTasks: SimulationHaulTask[];
    materialsToBuy: SimulationPurchase[];
    bpoToBuy: SimulationPurchase[];
    reprocessingJobs: SimulationReprocessingJobGroup[];
    bpcToCopy: SimulationCopyJob[];
    inventionJobs: SimulationInventionJob[];
    reactionJobs: SimulationIndustryJob[];
    manufacturingJobs: SimulationIndustryJob[];
    skillsRequired: SimulationSkillRequirement[];
  };
  /** Development-only diagnostic projection; never required for presentation. */
  ledgers?: SimulationLedgerView[];
}

/** Internal simulator result with the diagnostic ledger projection available. */
export type SimulationResultWithDiagnostics = SimulationResultV2 & {
  ledgers: SimulationLedgerView[];
};
