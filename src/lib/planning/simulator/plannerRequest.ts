import type { ClientPlanStockpile, PlanHaulExclusion, PlanStockItem } from "@/lib/planning/types";
import type { ClientCharacterStatus, ClientJobsResponse } from "@/lib/client/requestCache";
import type {
  ActivityLocationOption,
  StockLocationOption,
} from "@/components/PlannerStockpileEditor";
import type { FacilityGroupBonus } from "@/lib/planning/facilityBonuses";
import type { ProductionGroupKey } from "@/lib/planning/productionGroups";
import type { KnownStructure, PlannerSettings } from "@/lib/planning/preferences";
import type { SdeLanguage } from "@/lib/reference/languages";
import { expandStockpileItems } from "@/lib/planning/stockpileFittings";
import { facilitySettingsName } from "@/lib/planning/facilities";
import { formatLocationName } from "@/lib/reference/locationName";
import type { SimulationAsset, SimulationIndustryOutputMarker } from "./types";
import type { ValuationFacility, ValuationMarket } from "./valuationSnapshot";
import { filterSimulationAssetsByTakeAccess, prepareSimulationAssets } from "./requestAssets";
import {
  createSimulationCharacterProfiles,
  createSimulationSlotMap,
  hasUsableSimulationCharacterSnapshots,
  simulationTimeMultipliers,
} from "./requestProfiles";

/** Planner facility settings used to construct a simulator request. */
export type PlanLocationOption = {
  valuationFacility?: ValuationFacility;
  id: string;
  locationId: number;
  systemId: number;
  systemName?: string;
  name: string;
  locationType: "station" | "structure";
  baseYield: number;
  baseManufacturingMe: number;
  manufacturingTimeMultiplier: number;
  reactionTimeMultiplier: number;
  sizeId: number;
  activities: {
    manufacturing: boolean;
    reactions: boolean;
  };
  buildTypeGroups: Partial<Record<ProductionGroupKey, FacilityGroupBonus>>;
};

/** Large request inputs that change independently of the simulator switches. */
export type PlannerSimulationRequestBase = {
  valuationMarket?: ValuationMarket;
  valuationCloneState?: "omega" | "alpha" | "unknown";
  stockpiles: readonly ClientPlanStockpile[];
  stock: readonly PlanStockItem[];
  requestReady: boolean;
  settings: PlannerSettings;
  characterStatuses: readonly ClientCharacterStatus[];
  language: SdeLanguage;
  locationOptions: readonly PlanLocationOption[];
  cachedAssetLocations: readonly StockLocationOption[];
  knownStructures: readonly KnownStructure[];
  haulExclusions: readonly PlanHaulExclusion[];
  planningCharacterId?: number;
  jobs: ClientJobsResponse | null;
  /** Scheduling eligibility is independent of whether inventory is included. */
  schedulingEnabled?: boolean;
};

/** Combines planner, cached asset, and saved structure facilities without duplicate locations. */
export function getSharedLocationOptions(
  locationOptions: readonly PlanLocationOption[],
  cachedAssetLocations: readonly StockLocationOption[],
  knownStructures: readonly KnownStructure[],
): ActivityLocationOption[] {
  const seenLocationIds = new Set<number>();
  return [
    ...locationOptions.map((location) => ({
      locationId: location.locationId,
      systemId: location.systemId,
      systemName: location.systemName,
      name: location.name,
      kind: location.locationType,
      baseYield: location.baseYield,
      baseManufacturingMe: location.baseManufacturingMe,
    })),
    ...cachedAssetLocations,
    ...knownStructures.flatMap((structure) => {
      const locationId = structure.esiStructureId ?? structure.plannerLocationId;
      return locationId === undefined
        ? []
        : [
            {
              locationId,
              systemId: structure.systemId,
              systemName: structure.systemName,
              name: facilitySettingsName(structure.systemName, structure.name),
              kind: "structure" as const,
              baseYield: 0,
              baseManufacturingMe: 0,
            },
          ];
    }),
  ]
    .filter((location) => {
      if (seenLocationIds.has(location.locationId)) return false;
      seenLocationIds.add(location.locationId);
      return true;
    })
    .map((location) =>
      location.kind === "structure"
        ? { ...location, name: formatLocationName(location.systemName, location.name) }
        : location,
    );
}

/** Boolean simulator settings that are cheap to message separately to the worker. */
export type PlannerSimulationRequestOptions = {
  includeStock: boolean;
  simulateSurplus: boolean;
  allowInterStockpileHauling: boolean;
  onlyIncludeTakeAccessAssets: boolean;
};

/** Removes owner-specific metadata and de-duplicates simulator haul exclusions by route. */
function toSimulationHaulExclusions(
  exclusions: readonly PlanHaulExclusion[],
): Array<Pick<PlanHaulExclusion, "typeId" | "fromLocationId" | "toLocationId">> {
  const routeExclusions = new Map<
    string,
    Pick<PlanHaulExclusion, "typeId" | "fromLocationId" | "toLocationId">
  >();
  for (const exclusion of exclusions) {
    const routeOnly = {
      typeId: exclusion.typeId,
      fromLocationId: exclusion.fromLocationId,
      toLocationId: exclusion.toLocationId,
    };
    routeExclusions.set(
      `${routeOnly.typeId}:${routeOnly.fromLocationId}:${routeOnly.toLocationId}`,
      routeOnly,
    );
  }
  return [...routeExclusions.values()];
}

type PlannerAssetWithPresentation = PlanStockItem & {
  assembledVolume?: number;
  assemblyLineGroup?: string;
  packagedVolume?: number;
  techLevel?: number;
};

/** Removes presentation metadata before sending assets to the simulator. */
function toSimulationAsset(item: PlanStockItem): SimulationAsset {
  const normalizedActivity = item.activityName?.toLowerCase();
  const isBlueprintOutput =
    item.category === "blueprint"
    && item.inUse !== true
    && (normalizedActivity === "copying" || normalizedActivity === "invention");
  const industryOutput: SimulationIndustryOutputMarker | undefined =
    item.inBuild === true
    && (item.category === "item" || isBlueprintOutput)
    && (
      normalizedActivity === "manufacturing"
      || normalizedActivity === "reaction"
      || normalizedActivity === "reactions"
      || normalizedActivity === "copying"
      || normalizedActivity === "invention"
    )
      ? {
          activity:
            normalizedActivity === "manufacturing"
              ? "manufacturing"
              : normalizedActivity === "reaction" || normalizedActivity === "reactions"
                ? "reaction"
                : normalizedActivity,
          state:
            item.industryJobStatus === "cancelled" || item.industryJobStatus === "reverted"
              ? "excluded"
              : item.industryJobStatus === "active" || item.industryJobStatus === "paused"
                ? item.industryJobStatus
                : "available",
          ...(item.jobId !== undefined ? { sourceJobId: item.jobId } : {}),
          ...(item.industryJobEndDate ? { completionAt: item.industryJobEndDate } : {}),
        }
      : undefined;
  const {
    assembledVolume: _assembledVolume,
    assemblyLineGroup: _assemblyLineGroup,
    category: _category,
    name: _name,
    packagedVolume: _packagedVolume,
    blueprintType: _blueprintType,
    sourceLocationName: _sourceLocationName,
    sourceLocationKind: _sourceLocationKind,
    sourceSystemName: _sourceSystemName,
    techLevel: _techLevel,
    marketOrderIssuerId: _marketOrderIssuerId,
    inBuild: _inBuild,
    jobId: _jobId,
    industryJobStatus: _industryJobStatus,
    industryJobEndDate: _industryJobEndDate,
    activityName: _activityName,
    isCargoContainer: _isCargoContainer,
    isPackaged: _isPackaged,
    isContainedByShip: _isContainedByShip,
    isShip: _isShip,
    locationFlag: _locationFlag,
    ...simulationAsset
  } = item as PlannerAssetWithPresentation;
  return {
    ...simulationAsset,
    ...(industryOutput ? { industryOutput } : {}),
  };
}

/** Includes only plan-used financial facilities, also when the pilot is offline. */
function plannerValuationFacilities(
  locations: readonly ActivityLocationOption[],
  options: readonly PlanLocationOption[],
  structures: readonly KnownStructure[],
  usedLocationIds: ReadonlySet<number>,
): ValuationFacility[] {
  const computed = new Map(options.map((option) => [option.locationId, option.valuationFacility]));
  const known = new Map(
    structures.flatMap((structure) => {
      const locationId = structure.esiStructureId ?? structure.plannerLocationId;
      return locationId === undefined ? [] : [[locationId, structure] as const];
    }),
  );
  return locations.flatMap((location) => {
    if (!usedLocationIds.has(location.locationId) || location.systemId === undefined) return [];
    const existing = computed.get(location.locationId);
    if (existing) return [existing];
    if (location.kind === "station") {
      return [
        {
          locationId: location.locationId,
          systemId: location.systemId,
          locationType: "station" as const,
          rigTypeIds: [],
          taxRates: {},
          costMultipliers: {},
        },
      ];
    }
    const structure = known.get(location.locationId);
    if (!structure) return [];
    const rates = structure.jobTypes;
    return [
      {
        locationId: location.locationId,
        systemId: location.systemId,
        locationType: "structure" as const,
        typeId: structure.typeId,
        rigTypeIds: structure.rigTypeIds.filter((id) => id > 0),
        securityStatus: structure.securityStatus,
        settingsLastModified: structure.settingsLastModified,
        costMultipliers: {},
        taxRates: Object.fromEntries(
          (
            [
              ["manufacturing", rates?.standard],
              ["reaction", rates?.reactions],
              ["copying", rates?.research],
              ["invention", rates?.invention],
              ["reprocessing", rates?.reprocessing],
            ] as const
          ).flatMap(([activity, rate]) => (rate === undefined ? [] : [[activity, rate / 100]])),
        ),
        manufacturingCapitalTaxRate: rates?.capital === undefined ? undefined : rates.capital / 100,
        manufacturingSupercapitalTaxRate:
          rates?.supercapital === undefined ? undefined : rates.supercapital / 100,
        reactionTaxRates: {
          biochemical: rates?.biochemical === undefined ? undefined : rates.biochemical / 100,
          composite: rates?.composite === undefined ? undefined : rates.composite / 100,
          hybrid: rates?.hybrid === undefined ? undefined : rates.hybrid / 100,
        },
      },
    ];
  });
}

/** Builds the exact simulator request from planner state in a worker-compatible module. */
export function createPlannerSimulationRequest(
  input: PlannerSimulationRequestBase & PlannerSimulationRequestOptions,
) {
  const populatedStockpiles = input.stockpiles
    .filter((stockpile) => stockpile.isActive !== false)
    .map((stockpile) => ({
      ...stockpile,
      items: expandStockpileItems(stockpile.items),
    }))
    .filter((stockpile) => stockpile.items.length > 0);
  if (populatedStockpiles.length === 0) return null;
  if (input.includeStock && !input.requestReady) return null;

  const stock = input.includeStock ? input.stock : [];
  const simulationAssets = input.onlyIncludeTakeAccessAssets
    ? filterSimulationAssetsByTakeAccess(stock)
    : stock;
  const requestStock = prepareSimulationAssets(simulationAssets);
  const primaryStockpileLocations = populatedStockpiles[0].locations;
  const selectedManufacturingFacility = input.locationOptions.find(
    (location) => location.locationId === primaryStockpileLocations.manufacturing,
  );
  const selectedReactionFacility = input.locationOptions.find(
    (location) => location.locationId === primaryStockpileLocations.reactions,
  );
  const planningCharacter = input.characterStatuses.find(
    (character) => character.characterId === input.planningCharacterId,
  );
  const planningTimeMultipliers = simulationTimeMultipliers(
    planningCharacter?.skills?.body ?? undefined,
  );
  const sharedLocationOptions = getSharedLocationOptions(
    input.locationOptions,
    input.cachedAssetLocations,
    input.knownStructures,
  );
  // Catalogue choices are not plan inputs: only referenced locations need facility profiles.
  const usedLocationIds = new Set(
    populatedStockpiles.flatMap((stockpile) => [
      stockpile.locations.stock,
      stockpile.locations.manufacturing,
      stockpile.locations.reactions,
      stockpile.locations.reprocessing,
      stockpile.locations.copying,
      stockpile.locations.invention,
      ...Object.values<number>(stockpile.groupAssignments ?? {}),
    ]),
  );
  for (const item of requestStock) {
    const locationId = item.rootLocationId ?? item.sourceLocationId ?? item.locationId;
    if (locationId !== undefined) usedLocationIds.add(locationId);
  }

  return {
    language: input.language,
    ...(input.valuationMarket
      ? {
          valuationSettings: {
            market: input.valuationMarket,
            cloneState: input.valuationCloneState ?? "unknown",
            facilities: plannerValuationFacilities(
              sharedLocationOptions,
              input.locationOptions,
              input.knownStructures,
              usedLocationIds,
            ),
          },
        }
      : {}),
    stockpiles: populatedStockpiles.map((stockpile) => ({
      ...stockpile,
      items: stockpile.items.map(({ typeId, quantity, me, te, fromCompression }) => ({
        typeId,
        quantity,
        me,
        te,
        fromCompression,
      })),
    })),
    facilityProfiles: sharedLocationOptions.flatMap((location) => {
      if (location.systemId === undefined || !usedLocationIds.has(location.locationId)) return [];
      const facility = input.locationOptions.find(
        (candidate) => candidate.locationId === location.locationId,
      );
      return [
        {
          locationId: location.locationId,
          systemId: location.systemId,
          sizeId: facility?.sizeId ?? 0,
          buildTypeGroups: facility?.buildTypeGroups ?? {},
        },
      ];
    }),
    haulExclusions: toSimulationHaulExclusions(input.haulExclusions),
    assets: requestStock.map(toSimulationAsset),
    facilityTimeMultipliers: {
      manufacturing: selectedManufacturingFacility?.manufacturingTimeMultiplier ?? 1,
      reactions: selectedReactionFacility?.reactionTimeMultiplier ?? 1,
    },
    skillTimeMultipliers: {
      manufacturing: planningTimeMultipliers.manufacturing,
      reactions: planningTimeMultipliers.reactions,
    },
    settings: {
      includeCorporationAssets: input.settings.includeCorporationAssets,
      buildBlacklist: input.settings.buildBlacklist.map((item) => item.typeId),
      buyBlacklist: [],
      fallbackT1Me: input.settings.fallbackT1Me,
      fallbackT1Te: input.settings.fallbackT1Te,
      fallbackT2OrT3Me: input.settings.fallbackT2OrT3Me,
      fallbackT2OrT3Te: input.settings.fallbackT2OrT3Te,
    },
    simulation: {
      version: 1,
      schedulingEnabled:
        input.schedulingEnabled
        ?? hasUsableSimulationCharacterSnapshots(input.characterStatuses, input.jobs?.slotUsage),
      simulateSurplus: input.simulateSurplus,
      blockInterStockpileHauling: !input.allowInterStockpileHauling,
      maxReactionJobDurationHours: input.settings.maxReactionJobDurationHours,
      characters: createSimulationCharacterProfiles(input.characterStatuses),
      slots:
        input.schedulingEnabled === false
          ? []
          : createSimulationSlotMap(input.characterStatuses, input.jobs),
    },
  };
}
