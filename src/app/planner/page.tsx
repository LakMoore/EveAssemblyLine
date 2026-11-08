"use client";

import {
  startTransition,
  type ChangeEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { usePathname } from "next/navigation";
import { NoPrefetchLink } from "@/components/NoPrefetchLink";
import type {
  ClientBuildItem,
  ClientPlanStockpile,
  PlanHaulExclusion,
  PlanStockpileLocations,
  PlanStockItem,
} from "@/lib/planning/types";
import type { SimulationHaulTask } from "@/lib/planning/simulator/types";
import { filterSimulationAssetsByTakeAccess } from "@/lib/planning/simulator/requestAssets";
import {
  resetSimulationFingerprintStatus,
  setSimulationFingerprint,
  setSimulationFingerprintWorking,
} from "@/lib/client/simulationFingerprintStatus";
import {
  applyPendingStockpileActiveStates,
  clearCommittedStockpileActiveStates,
  getPendingStockpileActiveStates,
  resetPendingStockpileActiveStates,
  setPendingStockpileActiveState,
  subscribeToPendingStockpileActiveStates,
} from "@/lib/client/plannerStockpileActiveState";
import {
  createPlannerSimulationRequest,
  getSharedLocationOptions,
  type PlanLocationOption,
  type PlannerSimulationRequestBase,
  type PlannerSimulationRequestOptions,
} from "@/lib/planning/simulator/plannerRequest";
import type {
  PlannerFingerprintWorkerMessage,
  PlannerFingerprintWorkerResult,
} from "@/lib/planning/simulator/requestFingerprint.worker";
import { loadBuildList } from "@/lib/planning/buildListStore";
import { stockpileFittingSnapshotSchema } from "@/lib/planning/stockpileFittings";
import EveAuthorizationWarning from "@/components/EveAuthorizationWarning";
import {
  loadPlannerStockpiles,
  savePlannerStockpiles,
} from "@/lib/planning/plannerStockpilesStore";
import { loadStructures } from "@/lib/planning/structureStore";
import { isKnownStructureLocation, loadStockRecords } from "@/lib/planning/stockStore";
import { facilitySettingsKey, facilitySettingsName } from "@/lib/planning/facilities";
import { formatLocationName } from "@/lib/reference/locationName";
import {
  loadBuildBlacklist,
  loadExcludedLocationIds,
  loadPlannerLocations,
  saveExcludedLocationIds,
  savePlannerLocations,
} from "@/lib/planning/plannerPreferencesStore";
import {
  loadClientCharacterState,
  loadClientSession,
  loadClientAssets,
  loadClientJobs,
  groupClientAssetsByLocation,
  type ClientRefreshEventDetail,
  filterClientAssetsForPlanning,
  filterClientSellOrdersForPlanning,
  type ClientAssetsResponse,
  type ClientCharacterStatus,
  type ClientCorporationSource,
  type ClientJobsResponse,
} from "@/lib/client/requestCache";
import {
  loadSimulationResult,
  loadSimulationHaulExclusions,
  loadSimulationPreservedHaulTasks,
  saveSimulationState,
} from "@/lib/planning/planResultStore";
import { createSimulationEtag, simulationCalculationVersion } from "@/lib/planning/simulator/etag";
import { parseSimulatorRequest } from "@/lib/planning/simulator/schema";
import { simulationRequestFingerprint } from "@/lib/planning/simulator/requestFingerprint";
import { refreshSimulationValuation } from "@/lib/client/simulationValuation";
import PlannerValuationSettings from "@/components/PlannerValuationSettings";
import { marketHubs, type MarketHubId } from "@/lib/reference/marketHubs";
import {
  hasUsableSimulationCharacterSnapshots,
  simulationIndustrySkillIds,
} from "@/lib/planning/simulator/requestProfiles";
import {
  mergePlannerStockpileEfficiencies,
  refreshPlannerStockpileEfficiencies,
} from "@/lib/planning/reprocessingClient";
import {
  defaultLocations,
  defaultSettings,
  parsePlannerSettings,
  settingsStorageKey,
  type PlannerLocations,
  type PlannerSettings,
} from "@/lib/planning/preferences";
import type { SdeLanguage } from "@/lib/reference/languages";
import { fetchTypeMetadata } from "@/lib/reference/types";
import { fetchStationLocations } from "@/lib/reference/stations";
import { reconcilePasteListItems } from "@/lib/reference/pasteListOperations";
import { useAppLanguage } from "../AppShell";
import TypeIdentity from "@/components/TypeIdentity/TypeIdentity";
import SimulationResults from "@/components/SimulationResults";
import ActionButton from "@/components/ActionButton";
import TypeSearch from "@/components/TypeSearch";
import { toast } from "@/components/ui/toast";
import { trackAnalyticsEvent } from "@/lib/client/analyticsConsent";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import styles from "../page.module.css";
import {
  Clipboard,
  Copy as CopyIcon,
  FlaskConical,
  Info,
  ClipboardList,
  Minimize2,
  Settings2,
  Trash2,
  X,
  Download,
  Pencil,
  Plus,
  Upload,
} from "lucide-react";
import { eveTypeImageUrl } from "@/lib/eve/imageServer";
import { cn } from "@/lib/utils";
import PasteListDialog from "@/components/PasteListDialog";
import {
  PlannerStockpileDetailsDialog,
  PlannerStockpileItemsDialog,
  type ActivityLocationOption,
  type ProductionGroupOption,
  type StockLocationOption,
} from "@/components/PlannerStockpileEditor";
import type { ProductionGroupReference } from "@/lib/planning/productionGroups";
import { fetchProductionGroups } from "@/lib/reference/productionGroups";
import type { SimulationResultV2 } from "@/lib/planning/simulator/types";

type StockpileEditorMode = "details" | "items";

/** Keeps the switch responsive while deferring the planner-wide state update. */
function PlannerOptionSwitch({
  ariaLabel,
  checked,
  onCheckedChange,
  onPending,
  className,
  switchAfterChildren = false,
  children,
}: {
  ariaLabel: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  onPending: (checked: boolean) => void;
  className?: string;
  switchAfterChildren?: boolean;
  children: ReactNode;
}) {
  const [pendingChange, setPendingChange] = useState<{ from: boolean; to: boolean } | null>(null);
  const displayedChecked = pendingChange?.from === checked ? pendingChange.to : checked;

  return (
    <Label className={className ?? "flex items-center gap-2 text-sm"}>
      {!switchAfterChildren && children}
      <Switch
        aria-label={ariaLabel}
        checked={displayedChecked}
        onCheckedChange={(nextChecked) => {
          setPendingChange({ from: displayedChecked, to: nextChecked });
          onPending(nextChecked);
          startTransition(() => {
            onCheckedChange(nextChecked);
          });
        }}
      />
      {switchAfterChildren && children}
    </Label>
  );
}

/** Keeps simulation availability aligned with optimistic stockpile inclusion switches. */
function PlannerSimulateButton({
  stockpiles,
  disabled,
  isLoading,
  onClick,
}: {
  stockpiles: readonly ClientPlanStockpile[];
  disabled: boolean;
  isLoading: boolean;
  onClick: () => void;
}) {
  const pendingActiveStates = useSyncExternalStore(
    subscribeToPendingStockpileActiveStates,
    getPendingStockpileActiveStates,
    getPendingStockpileActiveStates,
  );
  const effectiveStockpiles = applyPendingStockpileActiveStates(stockpiles, pendingActiveStates);
  const hasActiveStockpileItems = effectiveStockpiles.some(
    (stockpile) =>
      stockpile.isActive !== false && stockpile.items.some((item) => item.isIncluded !== false),
  );

  return (
    <ActionButton
      type="button"
      disabled={disabled || !hasActiveStockpileItems}
      icon={FlaskConical}
      isLoading={isLoading}
      label="Simulate"
      loadingLabel="Simulating..."
      onClick={onClick}
    />
  );
}

/** Returns the strongest reaction material saving configured for a facility's reaction groups. */
function reactionMaterialPercentage(location: Pick<PlanLocationOption, "buildTypeGroups">): number {
  const reactionBonuses = Object
    .entries(location.buildTypeGroups)
    .flatMap(([key, bonus]) =>
      key.endsWith("Reactions") ? [bonus.reactionMaterialPercentage] : [],
    );
  return reactionBonuses.length > 0 ? Math.min(...reactionBonuses) : 0;
}

/** Returns reaction material savings configured for each facility location. */
function simulationReactionMaterialBonuses(
  locations: readonly PlanLocationOption[],
): ReadonlyMap<number, number> {
  const bonuses = new Map<number, number>();
  for (const location of locations) {
    bonuses.set(location.locationId, reactionMaterialPercentage(location));
  }
  return bonuses;
}

/** Compares the request switches without relying on object identity. */
function plannerSimulationOptionsMatch(
  left: PlannerSimulationRequestOptions | undefined,
  right: PlannerSimulationRequestOptions,
): boolean {
  return (
    left !== undefined
    && left.includeStock === right.includeStock
    && left.simulateSurplus === right.simulateSurplus
    && left.allowInterStockpileHauling === right.allowInterStockpileHauling
    && left.onlyIncludeTakeAccessAssets === right.onlyIncludeTakeAccessAssets
  );
}

function getStockLocationId(item: PlanStockItem) {
  return item.rootLocationId ?? item.sourceLocationId ?? item.locationId;
}

function getPlannerStock(
  assets: ClientAssetsResponse | null,
  includeStock: boolean,
  excludedLocationIds: ReadonlySet<number>,
  settings: Pick<
    PlannerSettings,
    | "personalSellOrdersAsStock"
    | "allCorporationSellOrdersAsStock"
    | "myCorporationSellOrdersAsStock"
  >,
  characterIds: readonly number[],
): PlanStockItem[] {
  if (!includeStock || !assets) return [];
  const planningAssets = filterClientSellOrdersForPlanning(
    filterClientAssetsForPlanning(assets),
    settings,
    characterIds,
  );
  return (planningAssets.assets ?? []).filter((item) => {
    const locationId = getStockLocationId(item);
    return locationId === undefined || !excludedLocationIds.has(locationId);
  });
}

/** Returns formula stock before corporation hangar selections for visibility counts. */
function getVisibleReactionFormulaStock(
  assets: ClientAssetsResponse | null,
  includeStock: boolean,
  excludedLocationIds: ReadonlySet<number>,
): PlanStockItem[] {
  if (!includeStock || !assets) return [];
  return (assets.assets ?? []).filter((item) => {
    if (item.category !== "reactionformula") return false;
    const locationId = getStockLocationId(item);
    return locationId === undefined || !excludedLocationIds.has(locationId);
  });
}

function getStockpileLocations(stockpiles: readonly ClientPlanStockpile[]): Set<number> {
  const locations = new Set<number>();
  for (const stockpile of stockpiles) {
    for (const locationId of Object.values(stockpile.locations)) {
      if (typeof locationId === "number" && Number.isSafeInteger(locationId)) {
        locations.add(locationId);
      }
    }
    for (const locationId of Object.values(stockpile.groupAssignments ?? {})) {
      if (typeof locationId === "number" && Number.isSafeInteger(locationId)) {
        locations.add(locationId);
      }
    }
  }
  return locations;
}

function getReconciledExcludedLocationIds(
  stockpiles: readonly ClientPlanStockpile[],
  excludedLocationIds: readonly number[],
): number[] {
  const stockpileLocations = getStockpileLocations(stockpiles);
  return excludedLocationIds.filter((locationId) => !stockpileLocations.has(locationId));
}

/**
 * Loads saved stockpiles, or creates the primary destination from the legacy build list.
 *
 * @param language The SDE language used for item names.
 * @returns Localized stockpiles without waiting for facility-dependent enrichment.
 */
async function loadInitialPlannerStockpiles(language: SdeLanguage): Promise<ClientPlanStockpile[]> {
  const savedStockpiles = await loadPlannerStockpiles();
  if (savedStockpiles !== null) {
    return Promise.all(
      savedStockpiles.map(async (stockpile) => ({
        ...stockpile,
        items: await localizeItems(stockpile.items, language),
      })),
    );
  }
  const localizedItems = await localizeItems(await loadBuildList(), language);
  return [createPlannerStockpile(defaultLocations, localizedItems, "Primary destination")];
}

/**
 * Waits until the browser has had an opportunity to paint the current React update.
 *
 * @returns A promise that resolves after the next paint.
 */
function waitForNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        resolve();
      });
    });
  });
}

function selectSavedLocation(
  options: PlanLocationOption[],
  savedLocationId: number | undefined,
  defaultLocationId: number,
) {
  if (
    savedLocationId !== undefined
    && options.some((location) => location.locationId === savedLocationId)
  ) {
    return savedLocationId;
  }
  return options[0]?.locationId ?? defaultLocationId;
}

function ScrollTopButton({
  targetRef,
  headerRef,
}: {
  targetRef: RefObject<HTMLElement | null>;
  headerRef: RefObject<HTMLElement | null>;
}) {
  const [isFloating, setIsFloating] = useState(false);

  useEffect(() => {
    function updateFloatingState() {
      // Must match the breakpoint where the table headers become sticky.
      const isSticky = window.matchMedia("(min-width: 641px)").matches;
      const headerTop = headerRef.current?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
      setIsFloating(isSticky && headerTop <= 0);
    }

    updateFloatingState();
    window.addEventListener("scroll", updateFloatingState, { passive: true });
    window.addEventListener("resize", updateFloatingState);
    return () => {
      window.removeEventListener("scroll", updateFloatingState);
      window.removeEventListener("resize", updateFloatingState);
    };
  }, [headerRef]);

  return (
    <button
      type="button"
      className={`${styles.scrollTopButton} ${isFloating ? "" : styles.scrollTopButtonHidden}`}
      onClick={() => targetRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
      aria-label="Scroll to top of list"
      title="Scroll to top of list"
    >
      ↑
    </button>
  );
}

async function localizeItems(
  buildItems: ClientBuildItem[],
  targetLanguage: SdeLanguage,
): Promise<ClientBuildItem[]> {
  try {
    const metadata = await fetchTypeMetadata(
      buildItems.map((item) => item.typeId),
      targetLanguage,
    );
    const metadataByTypeId = new Map(metadata.map((item) => [item.typeId, item]));
    return buildItems.map((item) => {
      if (item.fitting) return item;
      const localizedItem = metadataByTypeId.get(item.typeId);
      return localizedItem
        ? {
            ...item,
            name: localizedItem.name,
            categoryName: localizedItem.assemblyLineGroup ?? "Unknown",
          }
        : item;
    });
  }
  catch {
    return buildItems;
  }
}

function stockpileLocationsFromPlannerLocations(
  locations: PlannerLocations,
): PlanStockpileLocations {
  return {
    stock: locations.manufacturing,
    manufacturing: locations.manufacturing,
    reactions: locations.reactions,
    reprocessing: locations.reprocessing ?? locations.manufacturing,
    copying: locations.copying ?? locations.manufacturing,
    invention: locations.invention ?? locations.manufacturing,
  };
}

function createPlannerStockpile(
  locations: PlannerLocations,
  items: ClientBuildItem[] = [],
  name = "New stock destination",
): ClientPlanStockpile {
  return {
    id: `stockpile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    isActive: true,
    locations: stockpileLocationsFromPlannerLocations(locations),
    items: items.map((item) => ({ ...item, isIncluded: item.isIncluded !== false })),
  };
}

function isImportedPlan(value: unknown): value is {
  stockpiles?: ClientPlanStockpile[];
  buckets?: ClientPlanStockpile[];
  settings?: unknown;
  includeAssets?: unknown;
  excludedLocationIds?: unknown;
} {
  if (!value || typeof value !== "object") return false;
  const importedValue = value as { stockpiles?: unknown; buckets?: unknown };
  const stockpiles = importedValue.stockpiles ?? importedValue.buckets;
  if (!Array.isArray(stockpiles) || stockpiles.length === 0) return false;
  return stockpiles.every((stockpile) => {
    if (!stockpile || typeof stockpile !== "object") return false;
    const candidate = stockpile as Partial<ClientPlanStockpile>;
    return (
      typeof candidate.id === "string"
      && typeof candidate.name === "string"
      && (candidate.isActive === undefined || typeof candidate.isActive === "boolean")
      && Array.isArray(candidate.items)
      && candidate.items.every(
        (item) =>
          Number.isInteger(item.typeId)
          && Number.isFinite(item.quantity)
          && item.quantity > 0
          && typeof item.name === "string"
          && (
            item.fitting === undefined
            || (
              stockpileFittingSnapshotSchema.safeParse(item.fitting).success
              && item.fitting.shipTypeId === item.typeId
            )
          )
          && (item.isIncluded === undefined || typeof item.isIncluded === "boolean"),
      )
      && candidate.locations !== undefined
      && Object
        .values(candidate.locations)
        .every((locationId) => Number.isSafeInteger(locationId) && Number(locationId) > 0)
    );
  });
}

function Planner() {
  const [items, setItems] = useState<ClientBuildItem[]>([]);
  const requirementsHeaderRef = useRef<HTMLParagraphElement>(null);
  const buildListHeaderRef = useRef<HTMLDivElement>(null);
  const { language } = useAppLanguage();
  const [planStatus, setPlanStatus] = useState("Ready to simulate");
  const [isPlanLoading, setIsPlanLoading] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);
  const [isExcludedLocationsModalOpen, setIsExcludedLocationsModalOpen] = useState(false);
  const [simulationResult, setSimulationResult] = useState<SimulationResultV2 | null>(null);
  const [isDeleteAllDialogOpen, setIsDeleteAllDialogOpen] = useState(false);
  const [isClearExcludedLocationsDialogOpen, setIsClearExcludedLocationsDialogOpen] =
    useState(false);
  const [stockpilePendingRemoval, setStockpilePendingRemoval] =
    useState<ClientPlanStockpile | null>(null);
  const [characterStatuses, setCharacterStatuses] = useState<ClientCharacterStatus[]>([]);
  const [jobs, setJobs] = useState<ClientJobsResponse | null>(null);
  const [clientAssets, setClientAssets] = useState<ClientAssetsResponse | null>(null);
  const [characterNamesById, setCharacterNamesById] = useState<Map<number, string>>(new Map());
  const [corporationNamesById, setCorporationNamesById] = useState<Map<number, string>>(new Map());
  const [activeCharacterNamesById, setActiveCharacterNamesById] = useState<Map<number, string>>(
    new Map(),
  );
  const [planningCharacterId, setPlanningCharacterId] = useState<number | undefined>();
  const [stockpiles, setStockpiles] = useState<ClientPlanStockpile[]>([]);
  const [stockpileImportRevision, setStockpileImportRevision] = useState(0);
  const [areStockpilesLoaded, setAreStockpilesLoaded] = useState(false);
  const [areBuildBlacklistLoaded, setAreBuildBlacklistLoaded] = useState(false);
  const [editingStockpile, setEditingStockpile] = useState<ClientPlanStockpile | null>(null);
  const [stockpileEditorMode, setStockpileEditorMode] = useState<StockpileEditorMode | null>(null);
  const [knownStructures, setKnownStructures] = useState<
    Awaited<ReturnType<typeof loadStructures>>
  >([]);
  const [areStructuresLoaded, setAreStructuresLoaded] = useState(false);
  const [areLocationOptionsLoaded, setAreLocationOptionsLoaded] = useState(false);
  const [areLocalLocationOptionsLoaded, setAreLocalLocationOptionsLoaded] = useState(false);
  const [locationOptionsLoadError, setLocationOptionsLoadError] = useState<string | null>(null);
  const [planImportInputKey, setPlanImportInputKey] = useState(0);
  const [excludedLocationIds, setExcludedLocationIds] = useState<number[]>([]);
  const [locationOptions, setLocationOptions] = useState<PlanLocationOption[]>([]);
  const [cachedAssetLocations, setCachedAssetLocations] = useState<StockLocationOption[]>([]);
  const [productionGroupReferences, setProductionGroupReferences] = useState<
    ProductionGroupReference[]
  >([]);
  const [includeStock, setIncludeStock] = useState(true);
  const [simulateSurplus, setSimulateSurplus] = useState(false);
  const [valuationMarketId, setValuationMarketId] = useState<MarketHubId>("jita");
  const [valuationCloneState, setValuationCloneState] = useState<"omega" | "alpha" | "unknown">(
    "omega",
  );
  const valuationHub = marketHubs.find((hub) => hub.id === valuationMarketId) ?? marketHubs[0];
  const valuationMarket = useMemo(
    () => ({
      regionId: valuationHub.regionId,
      stationId: valuationHub.stationId,
      systemId: valuationHub.systemId,
    }),
    [valuationHub],
  );
  const [scheduleActivities, setScheduleActivities] = useState(true);
  const [allowInterStockpileHauling, setAllowInterStockpileHauling] = useState(false);
  const [onlyIncludeTakeAccessAssets, setOnlyIncludeTakeAccessAssets] = useState(false);
  const [simulationHaulExclusions, setSimulationHaulExclusions] = useState<PlanHaulExclusion[]>([]);
  const [simulationPreservedHaulTasks, setSimulationPreservedHaulTasks] = useState<
    SimulationHaulTask[]
  >([]);
  const [simulationStateLoaded, setSimulationStateLoaded] = useState(false);
  const fingerprintWorkerRef = useRef<Worker | null>(null);
  const fingerprintRevisionRef = useRef(0);
  const fingerprintTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [simulationCharactersLoadAttempt, setSimulationCharactersLoadAttempt] = useState(0);
  const simulationCharactersLoadKey = `${language}:${simulationCharactersLoadAttempt}`;
  const [simulationCharactersLoadedKey, setSimulationCharactersLoadedKey] = useState<string>();
  const [simulationCharactersLoadError, setSimulationCharactersLoadError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const simulationCharactersLoaded =
    simulationCharactersLoadedKey === simulationCharactersLoadKey
    && simulationCharactersLoadError?.key !== simulationCharactersLoadKey;
  const schedulingEnabled = isAuthenticated && simulationCharactersLoaded && scheduleActivities;
  const planRunStartedRef = useRef(false);
  const [corporationSources, setCorporationSources] = useState<ClientCorporationSource[]>([]);
  const [locations, setLocations] = useState<PlannerLocations>(defaultLocations);
  const [settings, setSettings] = useState<PlannerSettings>(() => {
    if (typeof window === "undefined") return defaultSettings;
    try {
      const stored = window.localStorage.getItem(settingsStorageKey);
      return stored ? parsePlannerSettings(JSON.parse(stored)) : defaultSettings;
    }
    catch {
      return defaultSettings;
    }
  });
  const pathname = usePathname();
  const previousPathnameRef = useRef(pathname);

  useEffect(() => {
    if (previousPathnameRef.current === pathname) return;
    previousPathnameRef.current = pathname;
    startTransition(() => {
      setSimulateSurplus(false);
    });
  }, [pathname]);

  useEffect(() => {
    void Promise
      .all([
        loadSimulationResult(),
        loadSimulationHaulExclusions(),
        loadSimulationPreservedHaulTasks(),
      ])
      .then(([savedSimulation, savedSimulationExclusions, savedPreservedHaulTasks]) => {
        if (planRunStartedRef.current) {
          setSimulationStateLoaded(true);
          return;
        }
        setSimulationHaulExclusions(savedSimulationExclusions);
        setSimulationPreservedHaulTasks(savedPreservedHaulTasks);
        if (savedSimulation) setSimulationResult(savedSimulation);
        if (savedSimulation) {
          setPlanStatus("Simulation loaded from this browser");
        }
        setSimulationStateLoaded(true);
      })
      .catch(() => {
        setSimulationStateLoaded(true);
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    let activeCharacterIds = new Set<number>();
    let assetRevision = 0;
    /** Reads cancellation after asynchronous work without retaining an earlier narrowed value. */
    function isAssetLoadCancelled(): boolean {
      return cancelled;
    }
    const loadKey = `${language}:${simulationCharactersLoadAttempt}`;
    void loadClientSession()
      .then(async (session) => {
        if (cancelled) return;
        setIsAuthenticated(Boolean(session.authenticated));
        if (!session.authenticated) {
          setSimulationCharactersLoadError({
            key: loadKey,
            message: "Sign in and connect an active character to enable scheduling.",
          });
          return;
        }
        const revision = assetRevision;
        const [loadedAssets, loadedJobs] = await Promise.all([
          loadClientAssets(language),
          loadClientJobs(),
        ]);
        const assets = revision === assetRevision ? loadedAssets : await loadClientAssets(language);
        if (isAssetLoadCancelled()) return;
        setClientAssets(assets);
        setJobs(loadedJobs);
        setCorporationSources(assets.corporationSources ?? []);
        const activeCharacters = (session.characters ?? []).filter(
          (character) => !character.onDeployment,
        );
        activeCharacterIds = new Set(activeCharacters.map((character) => character.characterId));
        setCharacterNamesById(
          new Map(
            (session.characters ?? []).map((character) => [
              character.characterId,
              character.characterName,
            ]),
          ),
        );
        setCorporationNamesById(
          new Map(
            (session.characters ?? []).flatMap((character) =>
              character.corporationId !== undefined && character.corporationName
                ? [[character.corporationId, character.corporationName] as const]
                : [],
            ),
          ),
        );
        setActiveCharacterNamesById(
          new Map(
            activeCharacters.map((character) => [character.characterId, character.characterName]),
          ),
        );
        const state = await loadClientCharacterState();
        const activeStatuses = (state.characters ?? []).filter((character) =>
          activeCharacterIds.has(character.characterId),
        );
        setCharacterStatuses(activeStatuses);
        setPlanningCharacterId((current) => current ?? activeStatuses[0]?.characterId);
        if (!hasUsableSimulationCharacterSnapshots(activeStatuses, loadedJobs.slotUsage)) {
          setSimulationCharactersLoadError({
            key: loadKey,
            message:
              activeStatuses.length === 0
                ? "Connect an active character with loaded state to schedule simulation activities."
                : "Character skill, job, or slot snapshots are incomplete. Simulation can run without scheduling.",
          });
          return;
        }
        setSimulationCharactersLoadError(null);
        setSimulationCharactersLoadedKey(loadKey);
      })
      .catch(() => {
        if (cancelled) return;
        setSimulationCharactersLoadError({
          key: loadKey,
          message:
            "Character and job data could not be loaded. Simulation can run without scheduling.",
        });
      });
    const handleRefresh = (event: Event) => {
      const revision = ++assetRevision;
      const detail = (event as CustomEvent<ClientRefreshEventDetail>).detail;
      void Promise
        .all([
          detail.state ? Promise.resolve(detail.state) : loadClientCharacterState(),
          detail.assets ? Promise.resolve(detail.assets) : loadClientAssets(language),
          detail.jobs ? Promise.resolve(detail.jobs) : loadClientJobs(),
        ])
        .then(([state, assets, loadedJobs]) => {
          if (cancelled || revision !== assetRevision) return;
          setClientAssets(assets);
          setJobs(loadedJobs);
          setCorporationSources(assets.corporationSources ?? []);
          const activeStatuses = (state.characters ?? []).filter((character) =>
            activeCharacterIds.has(character.characterId),
          );
          setCharacterStatuses(activeStatuses);
          if (!hasUsableSimulationCharacterSnapshots(activeStatuses, loadedJobs.slotUsage)) {
            setSimulationCharactersLoadError({
              key: loadKey,
              message:
                activeStatuses.length === 0
                  ? "Character refresh returned no active state. Simulation can run without scheduling."
                  : "Refreshed skill, job, or slot snapshots are incomplete. Simulation can run without scheduling.",
            });
            return;
          }
          setSimulationCharactersLoadError(null);
          setSimulationCharactersLoadedKey(loadKey);
        })
        .catch(() => {
          if (cancelled) return;
          setSimulationCharactersLoadError({
            key: loadKey,
            message: "Character, asset, or job refresh failed. Scheduling is unavailable.",
          });
        });
    };
    const handleFacilitiesChanged = () => {
      const revision = ++assetRevision;
      void loadClientAssets(language)
        .then((assets) => {
          if (cancelled || revision !== assetRevision) return;
          setClientAssets(assets);
        })
        .catch(() => undefined);
    };
    window.addEventListener("assembly-line-esi-refreshed", handleRefresh);
    window.addEventListener("assembly-line-facilities-changed", handleFacilitiesChanged);
    return () => {
      cancelled = true;
      window.removeEventListener("assembly-line-esi-refreshed", handleRefresh);
      window.removeEventListener("assembly-line-facilities-changed", handleFacilitiesChanged);
    };
  }, [language, simulationCharactersLoadAttempt]);

  const excludedStockLocationIds = useMemo(
    () => new Set(excludedLocationIds),
    [excludedLocationIds],
  );
  const eligibleStock = useMemo(
    () =>
      getPlannerStock(
        clientAssets,
        true,
        excludedStockLocationIds,
        settings,
        characterStatuses.map((character) => character.characterId),
      ),
    [characterStatuses, clientAssets, excludedStockLocationIds, settings],
  );
  const stock = includeStock ? eligibleStock : [];
  const takeAccessStock = useMemo(
    () => filterSimulationAssetsByTakeAccess(eligibleStock),
    [eligibleStock],
  );
  const blueprintCountStock = onlyIncludeTakeAccessAssets
    ? includeStock
      ? takeAccessStock.filter((item) => !item.inBuild || item.inUse)
      : []
    : stock;
  const visibleReactionFormulaStock = useMemo(
    () =>
      onlyIncludeTakeAccessAssets
        ? includeStock
          ? takeAccessStock.filter((item) => item.category === "reactionformula")
          : []
        : getVisibleReactionFormulaStock(clientAssets, includeStock, excludedStockLocationIds),
    [
      clientAssets,
      excludedStockLocationIds,
      includeStock,
      onlyIncludeTakeAccessAssets,
      takeAccessStock,
    ],
  );
  function updateLocations(next: Partial<Pick<PlannerLocations, "manufacturing" | "reactions">>) {
    const updatedLocations = { ...locations, ...next };
    setLocations(updatedLocations);
    void savePlannerLocations(updatedLocations);
  }

  function reactionSkillBonus(characterId: number | undefined) {
    const character = characterStatuses.find((entry) => entry.characterId === characterId);
    const skill = character?.skills?.body?.find(
      (entry) => entry.skillId === simulationIndustrySkillIds.reactions,
    );
    return (skill?.activeSkillLevel ?? 0) * 4;
  }

  useEffect(() => {
    void loadBuildBlacklist().then(
      (buildBlacklist) => {
        if (buildBlacklist) setSettings((current) => ({ ...current, buildBlacklist }));
        setAreBuildBlacklistLoaded(true);
      },
      () => {
        setAreBuildBlacklistLoaded(true);
      },
    );
    Promise
      .all([loadExcludedLocationIds(), loadInitialPlannerStockpiles(language)])
      .then(([loadedExcludedLocationIds, loadedStockpiles]) => {
        const nextExcludedLocationIds = getReconciledExcludedLocationIds(
          loadedStockpiles,
          loadedExcludedLocationIds,
        );
        setExcludedLocationIds(nextExcludedLocationIds);
        if (nextExcludedLocationIds.length !== loadedExcludedLocationIds.length) {
          void saveExcludedLocationIds(nextExcludedLocationIds);
        }
        setItems(loadedStockpiles[0]?.items ?? []);
        setStockpiles(loadedStockpiles);
        // Efficiencies can wait on facilities, so they fill in after stockpiles render.
        void refreshPlannerStockpileEfficiencies(language, loadedStockpiles).then(
          (enrichedStockpiles) => {
            const enrichedById = new Map(
              enrichedStockpiles.map((stockpile) => [stockpile.id, stockpile]),
            );
            setStockpiles((current) =>
              current.map((stockpile) =>
                mergePlannerStockpileEfficiencies(stockpile, enrichedById.get(stockpile.id)),
              ),
            );
          },
        );
      })
      .catch(() => {
        setItems([]);
        setStockpiles([]);
      })
      .finally(() => {
        setAreStockpilesLoaded(true);
      });
  }, [language]);

  useEffect(() => {
    void loadStructures()
      .then(
        (structures) => {
          setKnownStructures(structures);
        },
        () => {
          setKnownStructures([]);
        },
      )
      .finally(() => {
        setAreStructuresLoaded(true);
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    /** Reads effect cancellation after awaits, when cleanup may have changed it. */
    function isLocationLoadCancelled(revision: number): boolean {
      return cancelled || revision !== locationLoadRevision;
    }
    let locationLoadRevision = 0;
    async function loadLocationOptions(revision: number, reload = false) {
      setAreLocationOptionsLoaded(false);
      setAreLocalLocationOptionsLoaded(false);
      setLocationOptionsLoadError(null);
      const [storedLocations, stockRecords] = await Promise.all([
        loadPlannerLocations(),
        loadStockRecords(),
      ]);
      if (isLocationLoadCancelled(revision)) return;
      // Manual nominations remain selectable without an authenticated asset snapshot.
      const manualLocations: StockLocationOption[] = stockRecords.flatMap((record) => {
        if (record.source !== undefined || record.structureId === null) return [];
        if (isKnownStructureLocation(record, knownStructures)) return [];
        const nominatedId = Number(record.structureId);
        if (!Number.isSafeInteger(nominatedId) || nominatedId <= 0) return [];
        return [
          {
            locationId: nominatedId,
            systemId: record.systemId,
            systemName: record.systemName,
            name: record.structureName,
            kind: "station",
            baseYield: 0,
            baseManufacturingMe: 0,
          },
        ];
      });
      setCachedAssetLocations(manualLocations);
      const stations = await fetchStationLocations(language);
      if (isLocationLoadCancelled(revision)) return;
      setCachedAssetLocations([...stations, ...manualLocations]);
      setAreLocalLocationOptionsLoaded(true);
      const [data, productionGroups] = await Promise.all([
        loadClientAssets(language, reload).catch(() => null),
        fetchProductionGroups(language).catch(() => []),
      ]);
      if (isLocationLoadCancelled(revision)) return;
      if (data) setClientAssets(data);
      const assetLocations = data
        ? groupClientAssetsByLocation(filterClientAssetsForPlanning(data))
        : [];
      setCachedAssetLocations([
        ...stations,
        ...assetLocations
          .filter((location) => location.locationType !== "anchored")
          .map((location) => ({
            locationId: location.locationId,
            name: location.name,
            kind: location.locationType,
            systemId: location.systemId,
            baseYield: 0,
            baseManufacturingMe: 0,
          })),
        ...manualLocations,
      ]);
      const localStructuresByFacilityKey = new Map(
        knownStructures.flatMap((structure) =>
          structure.plannerLocationId === undefined
            ? []
            : [
                [
                  facilitySettingsKey(
                    structure.systemId,
                    facilitySettingsName(structure.systemName, structure.name),
                  ),
                  structure,
                ] as const,
              ],
        ),
      );
      const options = (data?.facilities ?? []).flatMap((facility) => {
        const localStructure = localStructuresByFacilityKey.get(
          facilitySettingsKey(
            facility.systemId,
            facilitySettingsName(facility.systemName, facility.name),
          ),
        );
        const locationId =
          localStructure?.plannerLocationId
          ?? (typeof facility.id === "number"
          && Number.isSafeInteger(facility.id)
          && facility.id > 0
            ? facility.id
            : undefined);
        if (locationId === undefined) return [];
        return [
          {
            id: String(facility.id),
            locationId,
            systemId: facility.systemId,
            systemName: facility.systemName,
            name: facility.name,
            locationType: facility.locationType,
            baseYield: (facility.activities.reprocessing.baseYield ?? 0) * 100,
            baseManufacturingMe: facility.activities.manufacturing.materialConsumption ?? 0,
            manufacturingTimeMultiplier:
              facility.activities.manufacturing.rawJobDurationMultiplier ?? 1,
            reactionTimeMultiplier: facility.activities.reactions.rawJobDurationMultiplier ?? 1,
            sizeId: facility.sizeId,
            activities: {
              manufacturing: facility.activities.manufacturing.available,
              reactions: facility.activities.reactions.available,
            },
            buildTypeGroups: facility.buildTypeGroups,
            valuationFacility: {
              locationId,
              systemId: facility.systemId,
              locationType: facility.locationType,
              typeId: facility.typeId > 0 ? facility.typeId : undefined,
              rigTypeIds: facility.rigTypeIds.filter((id) => id > 0),
              securityStatus: facility.securityStatus,
              taxRates: Object.fromEntries(
                (
                  [
                    ["manufacturing", facility.activities.manufacturing.standard.taxRate],
                    ["reaction", facility.activities.reactions.taxRate],
                    ["copying", facility.activities.copying.taxRate],
                    ["invention", facility.activities.invention.taxRate],
                    [
                      "reprocessing",
                      facility.locationType === "station"
                        ? undefined
                        : facility.activities.reprocessing.taxRate,
                    ],
                  ] as const
                ).flatMap(([activity, rate]) =>
                  typeof rate === "number" ? [[activity, rate / 100] as const] : [],
                ),
              ),
              manufacturingCapitalTaxRate:
                facility.activities.manufacturing.capital.taxRate === undefined
                  ? undefined
                  : facility.activities.manufacturing.capital.taxRate / 100,
              manufacturingSupercapitalTaxRate:
                facility.activities.manufacturing.supercapital.taxRate === undefined
                  ? undefined
                  : facility.activities.manufacturing.supercapital.taxRate / 100,
              reactionTaxRates: {
                biochemical:
                  facility.activities.reactions.biochemical.taxRate === undefined
                    ? undefined
                    : facility.activities.reactions.biochemical.taxRate / 100,
                composite:
                  facility.activities.reactions.composite.taxRate === undefined
                    ? undefined
                    : facility.activities.reactions.composite.taxRate / 100,
                hybrid:
                  facility.activities.reactions.hybrid.taxRate === undefined
                    ? undefined
                    : facility.activities.reactions.hybrid.taxRate / 100,
              },
              costMultipliers: {},
              settingsLastModified: facility.settingsLastModified,
            },
          },
        ];
      });
      const manufacturingOptions = options
        .slice()
        .sort(
          (left, right) =>
            left.baseManufacturingMe - right.baseManufacturingMe
            || left.name.localeCompare(right.name),
        );
      const reactionOptions = options
        .slice()
        .sort(
          (left, right) =>
            reactionMaterialPercentage(left) - reactionMaterialPercentage(right)
            || left.name.localeCompare(right.name),
        );
      const nextLocations = {
        ...defaultLocations,
        ...storedLocations,
        manufacturing: selectSavedLocation(
          manufacturingOptions,
          storedLocations?.manufacturing,
          defaultLocations.manufacturing,
        ),
        reactions: selectSavedLocation(
          reactionOptions,
          storedLocations?.reactions,
          defaultLocations.reactions,
        ),
      };
      setLocationOptions(options);
      setProductionGroupReferences(productionGroups);
      setLocations(nextLocations);
      void savePlannerLocations(nextLocations);
      setAreLocationOptionsLoaded(true);
    }

    function handleFacilitiesRefresh() {
      const revision = ++locationLoadRevision;
      void loadLocationOptions(revision).catch(() => {
        if (!isLocationLoadCancelled(revision)) {
          setLocationOptions([]);
          setAreLocalLocationOptionsLoaded(true);
          setLocationOptionsLoadError(
            "Could not load saved locations. Reload Planner to try again.",
          );
          setAreLocationOptionsLoaded(true);
        }
      });
    }
    handleFacilitiesRefresh();
    window.addEventListener("assembly-line-esi-refreshed", handleFacilitiesRefresh);
    window.addEventListener("assembly-line-facilities-changed", handleFacilitiesRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("assembly-line-esi-refreshed", handleFacilitiesRefresh);
      window.removeEventListener("assembly-line-facilities-changed", handleFacilitiesRefresh);
    };
  }, [knownStructures, language]);

  useEffect(() => {
    if (areStockpilesLoaded) void savePlannerStockpiles(stockpiles);
  }, [areStockpilesLoaded, stockpiles]);
  useEffect(() => {
    clearCommittedStockpileActiveStates(stockpiles);
  }, [stockpiles]);

  async function submitPlan(
    exclusions: Set<number>,
    simulationExclusions: readonly PlanHaulExclusion[] = simulationHaulExclusions,
    preservedHaulTasks: readonly SimulationHaulTask[] = simulationPreservedHaulTasks,
  ): Promise<boolean> {
    let effectiveStockpiles = applyPendingStockpileActiveStates(stockpiles);
    const activeStockpiles = effectiveStockpiles.filter(
      (stockpile) => stockpile.isActive !== false,
    );
    const populatedStockpiles = activeStockpiles
      .map((stockpile) => ({
        ...stockpile,
        items: stockpile.items.filter((item) => item.isIncluded !== false),
      }))
      .filter((stockpile) => stockpile.items.length > 0);
    const plannerItems = populatedStockpiles.flatMap((stockpile) => stockpile.items);
    if (plannerItems.length === 0 || isPlanLoading || !simulationStateLoaded) return false;
    planRunStartedRef.current = true;
    flushSync(() => {
      setIsPlanLoading(true);
      setPlanStatus("Simulating...");
    });
    await waitForNextPaint();
    let simulationSucceeded = false;
    try {
      const stockpilesWithoutEfficiencies = populatedStockpiles.filter(
        (stockpile) => Object.keys(stockpile.reprocessingEfficiencies ?? {}).length === 0,
      );
      if (stockpilesWithoutEfficiencies.length > 0) {
        setPlanStatus("Calculating compression efficiencies...");
        const refreshed = await refreshPlannerStockpileEfficiencies(
          language,
          stockpilesWithoutEfficiencies,
          false,
          clientAssets ? { facilities: clientAssets.facilities ?? [] } : undefined,
        );
        if (
          refreshed.some(
            (stockpile) => Object.keys(stockpile.reprocessingEfficiencies ?? {}).length === 0,
          )
        ) {
          setPlanStatus(
            "Error: Could not calculate compression efficiencies. Try simulating again.",
          );
          return false;
        }
        const refreshedById = new Map(refreshed.map((stockpile) => [stockpile.id, stockpile]));
        effectiveStockpiles = effectiveStockpiles.map(
          (stockpile) => refreshedById.get(stockpile.id) ?? stockpile,
        );
        setStockpiles((current) =>
          current.map((stockpile) =>
            mergePlannerStockpileEfficiencies(stockpile, refreshedById.get(stockpile.id)),
          ),
        );
      }
      if (includeStock && isAuthenticated && !clientAssets) {
        setPlanStatus("Account assets are still loading");
        return false;
      }
      const requestBody = createPlannerSimulationRequest({
        valuationMarket,
        valuationCloneState,
        stockpiles: effectiveStockpiles,
        stock: getPlannerStock(
          clientAssets,
          includeStock,
          exclusions,
          settings,
          characterStatuses.map((character) => character.characterId),
        ),
        requestReady: !(includeStock && isAuthenticated && !clientAssets),
        settings,
        characterStatuses,
        language,
        locationOptions,
        cachedAssetLocations,
        knownStructures,
        haulExclusions: simulationExclusions,
        planningCharacterId,
        jobs,
        schedulingEnabled,
        includeStock,
        simulateSurplus,
        allowInterStockpileHauling,
        onlyIncludeTakeAccessAssets,
      });
      if (!requestBody) return false;
      const requestFingerprintRevision = fingerprintRevisionRef.current;
      const submittedPlanningFingerprint = await simulationRequestFingerprint(requestBody);
      const response = await fetch(
        "/api/plan/simulate",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(simulationResult?.metadata.simulatorVersion === simulationCalculationVersion
              ? {
                  "If-None-Match": createSimulationEtag(
                    simulationResult.metadata.normalizedInputHash,
                    simulationResult.metadata.sdeRevision,
                    simulationCalculationVersion,
                  ),
                }
              : {}),
          },
          body: JSON.stringify(requestBody),
        },
      );
      if (response.status === 304) {
        if (!simulationResult) {
          setPlanStatus("Error: The unchanged simulation result is no longer available");
          return false;
        }
      }
      const data =
        response.status === 304
          ? null
          : ((await response.json()) as SimulationResultV2 | { error?: string });
      if (!response.ok && response.status !== 304) {
        setPlanStatus(
          `Error: ${
            data && typeof data === "object" && "error" in data && data.error
              ? data.error
              : "Could not simulate plan"
          }`,
        );
        return false;
      }
      let nextSimulationResult = (data as SimulationResultV2 | null) ?? simulationResult;
      if (!nextSimulationResult) {
        setPlanStatus("Error: The simulator returned no result");
        return false;
      }
      if (
        submittedPlanningFingerprint
        && fingerprintRevisionRef.current === requestFingerprintRevision
      ) {
        setSimulationFingerprint("planner", submittedPlanningFingerprint);
      }
      setPlanStatus("Refreshing installation costs and market prices...");
      nextSimulationResult = await refreshSimulationValuation(
        parseSimulatorRequest(requestBody),
        nextSimulationResult,
      );
      const simulationStateSaved = await saveSimulationState(
        nextSimulationResult,
        simulationExclusions,
        preservedHaulTasks,
      );
      if (!simulationStateSaved) {
        setPlanStatus("Simulation updated, but could not save it in this browser");
        return false;
      }
      flushSync(() => {
        setSimulationResult(nextSimulationResult);
        setSimulationHaulExclusions([...simulationExclusions]);
        setSimulationPreservedHaulTasks([...preservedHaulTasks]);
      });
      await savePlannerLocations(locations);
      setPlanStatus("Simulation updated just now");
      simulationSucceeded = true;
      return true;
    }
    catch {
      setPlanStatus("Error: Could not reach the planning service");
      return false;
    }
    finally {
      trackAnalyticsEvent("simulate", { outcome: simulationSucceeded ? "success" : "failure" });
      setIsPlanLoading(false);
    }
  }

  /** Re-runs the simulator with the current haul-row exclusions. */
  async function updateSimulationHaulExclusions(
    exclusions: readonly PlanHaulExclusion[],
    preservedHaulTasks: readonly SimulationHaulTask[] = simulationPreservedHaulTasks,
  ): Promise<boolean> {
    return submitPlan(new Set(excludedLocationIds), exclusions, preservedHaulTasks);
  }

  /** Clears haul-tab exclusions and refreshes the simulator with every route enabled. */
  async function clearSimulationHaulExclusions(): Promise<boolean> {
    const succeeded = await submitPlan(new Set(excludedLocationIds), [], []);
    return succeeded;
  }

  /** Excludes a simulator haul source location and recalculates the simulator result. */
  async function excludeSimulationLocation(fromLocationId: number): Promise<void> {
    const nextExcludedLocationIds = new Set(excludedLocationIds);
    nextExcludedLocationIds.add(fromLocationId);
    const nextIds = [...nextExcludedLocationIds];
    setExcludedLocationIds(nextIds);
    const savePromise = saveExcludedLocationIds(nextIds);
    await submitPlan(nextExcludedLocationIds);
    await savePromise;
  }

  async function removeExcludedLocation(locationId: number) {
    const nextExcludedLocationIds = excludedLocationIds.filter((id) => id !== locationId);
    setExcludedLocationIds(nextExcludedLocationIds);
    const savePromise = saveExcludedLocationIds(nextExcludedLocationIds);
    await submitPlan(new Set(nextExcludedLocationIds));
    await savePromise;
  }

  async function clearExcludedLocations() {
    setExcludedLocationIds([]);
    setIsExcludedLocationsModalOpen(false);
    const savePromise = saveExcludedLocationIds([]);
    await submitPlan(new Set());
    await savePromise;
  }

  function saveStockpile(stockpile: ClientPlanStockpile): boolean {
    const nextStockpiles = stockpiles.some((existing) => existing.id === stockpile.id)
      ? stockpiles.map((existing) => (existing.id === stockpile.id ? stockpile : existing))
      : [...stockpiles, stockpile];
    setStockpiles((current) => {
      const existingIndex = current.findIndex((existing) => existing.id === stockpile.id);
      if (existingIndex < 0) return [...current, stockpile];
      return current.map((existing, index) => (index === existingIndex ? stockpile : existing));
    });
    const nextExcludedLocationIds = getReconciledExcludedLocationIds(
      nextStockpiles,
      excludedLocationIds,
    );
    if (nextExcludedLocationIds.length !== excludedLocationIds.length) {
      setExcludedLocationIds(nextExcludedLocationIds);
      void saveExcludedLocationIds(nextExcludedLocationIds);
    }
    void refreshPlannerStockpileEfficiencies(language, [stockpile], true).then(([updated]) => {
      if (!updated.reprocessingEfficiencies) return;
      setStockpiles((current) =>
        current.map((existing) => (existing.id === updated.id ? updated : existing)),
      );
    });
    setEditingStockpile(null);
    setStockpileEditorMode(null);
    return true;
  }

  function openNewStockpile() {
    setEditingStockpile(
      createPlannerStockpile(
        {
          ...locations,
          manufacturing: stockpiles[0]?.locations.manufacturing ?? locations.manufacturing,
          reactions: stockpiles[0]?.locations.reactions ?? locations.reactions,
        },
        [],
        `Stock destination ${stockpiles.length + 1}`,
      ),
    );
    setStockpileEditorMode("details");
  }

  function openStockpileDetails(stockpile: ClientPlanStockpile) {
    setEditingStockpile(stockpile);
    setStockpileEditorMode("details");
  }

  function openStockpileItems(stockpile: ClientPlanStockpile) {
    setEditingStockpile(stockpile);
    setStockpileEditorMode("items");
  }

  function closeStockpileEditor() {
    setEditingStockpile(null);
    setStockpileEditorMode(null);
  }

  function removeStockpile(stockpileId: string) {
    if (stockpiles.length <= 1) {
      toast.add({ description: "Keep at least one stockpile.", type: "error" });
      return;
    }
    setStockpiles((current) => current.filter((stockpile) => stockpile.id !== stockpileId));
  }

  function requestStockpileRemoval(stockpile: ClientPlanStockpile) {
    if (stockpiles.length <= 1) {
      removeStockpile(stockpile.id);
      return;
    }
    setStockpilePendingRemoval(stockpile);
  }

  function confirmStockpileRemoval() {
    if (!stockpilePendingRemoval) return;
    removeStockpile(stockpilePendingRemoval.id);
    setStockpilePendingRemoval(null);
  }

  function exportPlan() {
    const payload = {
      format: "assembly-line-plan",
      version: 1,
      exportedAt: new Date().toISOString(),
      stockpiles,
      settings,
      includeAssets: includeStock,
      excludedLocationIds,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "assembly-line-plan.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function importPlan(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!isImportedPlan(parsed)) {
        throw new Error("The file does not contain valid plan stockpiles.");
      }
      const importedStockpiles = parsed.stockpiles ?? parsed.buckets;
      if (!importedStockpiles) throw new Error("The file does not contain valid plan stockpiles.");
      const localizedStockpiles = await Promise.all(
        importedStockpiles.map(async (stockpile) => ({
          ...stockpile,
          items: await localizeItems(stockpile.items, language),
        })),
      );
      const enrichedStockpiles = await refreshPlannerStockpileEfficiencies(
        language,
        localizedStockpiles,
        true,
      );
      resetPendingStockpileActiveStates();
      setStockpileImportRevision((revision) => revision + 1);
      setStockpiles(enrichedStockpiles);
      if (typeof parsed.settings === "object" && parsed.settings !== null) {
        setSettings(parsePlannerSettings(parsed.settings));
      }
      if (typeof parsed.includeAssets === "boolean") setIncludeStock(parsed.includeAssets);
      if (
        Array.isArray(parsed.excludedLocationIds)
        && parsed.excludedLocationIds.every(
          (locationId) => Number.isSafeInteger(locationId) && locationId > 0,
        )
      ) {
        const importedExcludedLocationIds = parsed.excludedLocationIds as number[];
        setExcludedLocationIds(importedExcludedLocationIds);
        await saveExcludedLocationIds(importedExcludedLocationIds);
      }
      toast.add({ description: "Plan imported" });
    }
    catch (error) {
      toast.add({
        description: error instanceof Error ? error.message : "Could not import plan",
        type: "error",
      });
    }
    setPlanImportInputKey((key) => key + 1);
  }

  async function copyBuildList() {
    try {
      await navigator.clipboard.writeText(
        items.map((item) => `${item.name}\t${item.quantity}`).join("\n"),
      );
      toast.add({ description: "Build list multibuy copied" });
    }
    catch {
      toast.add({ description: "Could not copy build list multibuy", type: "error" });
    }
  }

  function removeCompressionItems() {
    if (!items.some((item) => item.fromCompression)) return;
    if (!window.confirm("Remove all items added from Compression?")) return;
    setItems((current) => current.filter((item) => !item.fromCompression));
  }

  function deleteAllItems() {
    if (items.length === 0) return;
    setIsDeleteAllDialogOpen(true);
  }

  function confirmDeleteAllItems() {
    setItems([]);
    setIsDeleteAllDialogOpen(false);
  }

  const sharedLocationOptions = useMemo<ActivityLocationOption[]>(
    () => getSharedLocationOptions(locationOptions, cachedAssetLocations, knownStructures),
    [cachedAssetLocations, knownStructures, locationOptions],
  );
  const selectedManufacturingLocation = sharedLocationOptions.find(
    (location) => location.locationId === locations.manufacturing,
  );
  const selectedReactionLocation = sharedLocationOptions.find(
    (location) => location.locationId === locations.reactions,
  );
  const activityLocationOptions = sharedLocationOptions;
  const plannerLocationSystemIds = new Map<number, number>(
    sharedLocationOptions.flatMap((location) =>
      location.systemId === undefined ? [] : [[location.locationId, location.systemId] as const],
    ),
  );
  const plannerSystemNames = new Map<number, string>(
    sharedLocationOptions.flatMap((location) =>
      location.systemId === undefined || location.systemName === undefined
        ? []
        : [[location.systemId, location.systemName] as const],
    ),
  );
  const stockLocationOptions: StockLocationOption[] = sharedLocationOptions;
  const fingerprintBaseInput = useMemo<PlannerSimulationRequestBase>(
    () => ({
      valuationMarket,
      valuationCloneState,
      stockpiles,
      stock: eligibleStock,
      requestReady: !isAuthenticated || clientAssets !== null,
      settings,
      characterStatuses,
      language,
      locationOptions,
      cachedAssetLocations,
      knownStructures,
      haulExclusions: simulationHaulExclusions,
      planningCharacterId,
      jobs,
      schedulingEnabled,
    }),
    [
      valuationMarket,
      valuationCloneState,
      characterStatuses,
      clientAssets,
      isAuthenticated,
      jobs,
      language,
      locationOptions,
      planningCharacterId,
      settings,
      cachedAssetLocations,
      eligibleStock,
      knownStructures,
      stockpiles,
      simulationHaulExclusions,
      schedulingEnabled,
    ],
  );
  const fingerprintOptions = useMemo<PlannerSimulationRequestOptions>(
    () => ({
      includeStock,
      simulateSurplus,
      allowInterStockpileHauling,
      onlyIncludeTakeAccessAssets,
    }),
    [allowInterStockpileHauling, includeStock, onlyIncludeTakeAccessAssets, simulateSurplus],
  );
  const fingerprintOptionsRef = useRef(fingerprintOptions);
  const fingerprintOptionsSentRef = useRef<PlannerSimulationRequestOptions | undefined>(undefined);
  const fingerprintInputsReady =
    simulationStateLoaded
    && areStockpilesLoaded
    && areBuildBlacklistLoaded
    && areStructuresLoaded
    && areLocationOptionsLoaded;
  useEffect(() => {
    const worker = new Worker(
      new URL("../../lib/planning/simulator/requestFingerprint.worker.ts", import.meta.url),
      { type: "module" },
    );
    fingerprintWorkerRef.current = worker;
    worker.onmessage = (event: MessageEvent<PlannerFingerprintWorkerResult>) => {
      if (event.data.revision !== fingerprintRevisionRef.current) return;
      if (fingerprintTimeoutRef.current !== undefined) {
        clearTimeout(fingerprintTimeoutRef.current);
        fingerprintTimeoutRef.current = undefined;
      }
      setSimulationFingerprint("planner", event.data.fingerprint);
    };
    worker.onerror = () => {
      fingerprintRevisionRef.current += 1;
      if (fingerprintTimeoutRef.current !== undefined) {
        clearTimeout(fingerprintTimeoutRef.current);
        fingerprintTimeoutRef.current = undefined;
      }
      setSimulationFingerprint("planner", null);
    };
    return () => {
      if (fingerprintTimeoutRef.current !== undefined) {
        clearTimeout(fingerprintTimeoutRef.current);
      }
      resetSimulationFingerprintStatus("planner");
      resetPendingStockpileActiveStates();
      worker.terminate();
      fingerprintWorkerRef.current = null;
    };
  }, []);
  function scheduleFingerprintTimeout(revision: number) {
    if (fingerprintTimeoutRef.current !== undefined) {
      clearTimeout(fingerprintTimeoutRef.current);
    }
    fingerprintTimeoutRef.current = setTimeout(
      () => {
        if (fingerprintRevisionRef.current !== revision) return;
        fingerprintRevisionRef.current += 1;
        fingerprintTimeoutRef.current = undefined;
        setSimulationFingerprint("planner", null);
      },
      10_000,
    );
  }

  function queueFingerprintOptions(options: PlannerSimulationRequestOptions) {
    const worker = fingerprintWorkerRef.current;
    if (!worker || !fingerprintInputsReady) return;
    fingerprintOptionsRef.current = options;
    fingerprintOptionsSentRef.current = options;
    const revision = ++fingerprintRevisionRef.current;
    setSimulationFingerprintWorking("planner", true);
    worker.postMessage({ type: "options", revision, options });
    scheduleFingerprintTimeout(revision);
  }

  useEffect(() => {
    const worker = fingerprintWorkerRef.current;
    if (!worker || !fingerprintInputsReady) return;
    const revision = ++fingerprintRevisionRef.current;
    setSimulationFingerprintWorking("planner", true);
    const message: PlannerFingerprintWorkerMessage = {
      type: "base",
      revision,
      input: fingerprintBaseInput,
    };
    worker.postMessage(message);
    scheduleFingerprintTimeout(revision);
  }, [fingerprintBaseInput, fingerprintInputsReady]);
  useEffect(() => {
    const worker = fingerprintWorkerRef.current;
    if (!worker || !fingerprintInputsReady) return;
    if (plannerSimulationOptionsMatch(fingerprintOptionsSentRef.current, fingerprintOptions)) {
      return;
    }
    fingerprintOptionsRef.current = fingerprintOptions;
    fingerprintOptionsSentRef.current = fingerprintOptions;
    const revision = ++fingerprintRevisionRef.current;
    setSimulationFingerprintWorking("planner", true);
    worker.postMessage({ type: "options", revision, options: fingerprintOptions });
    scheduleFingerprintTimeout(revision);
  }, [fingerprintInputsReady, fingerprintOptions]);

  function markFingerprintPending(key: keyof PlannerSimulationRequestOptions, checked: boolean) {
    queueFingerprintOptions({ ...fingerprintOptionsRef.current, [key]: checked });
  }

  function markPlannerRequestPending() {
    if (!fingerprintInputsReady || !fingerprintWorkerRef.current) return;
    fingerprintRevisionRef.current += 1;
    setSimulationFingerprintWorking("planner", true);
  }
  const stockpileLocations = getStockpileLocations(stockpiles);
  const directStockpileItemTypeIds = new Set(
    stockpiles
      .filter((stockpile) => stockpile.isActive !== false)
      .flatMap((stockpile) =>
        stockpile.items.filter((item) => item.isIncluded !== false).map((item) => item.typeId),
      ),
  );
  const plannerLocationNames = new Map<number, string>([
    ...stockpiles.flatMap((stockpile) =>
      stockpile.stockLocationName
        ? [[stockpile.locations.stock, stockpile.stockLocationName] as const]
        : [],
    ),
    ...sharedLocationOptions.map((location) => [location.locationId, location.name] as const),
    ...stock.flatMap((item) => {
      if (item.sourceLocationKind !== "anchored" || item.sourceSystemName === undefined) return [];
      const locationId = getStockLocationId(item);
      return locationId === undefined
        ? []
        : [[locationId, `${item.sourceSystemName} \u00abUndocked\u00bb`] as const];
    }),
  ]);
  const productionGroupOptions: ProductionGroupOption[] = productionGroupReferences.map((group) => {
    const facilities = locationOptions
      .filter(
        (location) =>
          location.activities[group.activity === "reaction" ? "reactions" : "manufacturing"]
          && location.buildTypeGroups[group.key] !== undefined,
      )
      .flatMap((location) => {
        const bonus = location.buildTypeGroups[group.key];
        if (!bonus) return [];
        return [
          {
            locationId: location.locationId,
            name:
              location.locationType === "structure"
                ? formatLocationName(location.systemName, location.name)
                : location.name,
            kind: location.locationType,
            baseYield: location.baseYield,
            baseManufacturingMe: location.baseManufacturingMe,
            sizeId: location.sizeId,
            materialPercentage:
              group.activity === "manufacturing"
                ? bonus.manufacturingMaterialPercentage
                : bonus.reactionMaterialPercentage,
            timePercentage:
              group.activity === "manufacturing"
                ? bonus.manufacturingTimePercentage
                : bonus.reactionTimePercentage,
          },
        ];
      })
      .sort(
        (left, right) =>
          left.materialPercentage - right.materialPercentage
          || left.sizeId - right.sizeId
          || left.name.localeCompare(right.name),
      );
    return { key: group.key, label: group.label, activity: group.activity, facilities };
  });

  function autoAssignGroupFacilities(stockpile: ClientPlanStockpile) {
    const popularity = new Map<number, number>();
    for (const existingStockpile of stockpiles) {
      for (const locationId of Object.values(existingStockpile.groupAssignments ?? {})) {
        popularity.set(locationId, (popularity.get(locationId) ?? 0) + 1);
      }
    }
    return Object.fromEntries(
      productionGroupOptions
        .filter((group) => group.facilities.length > 0)
        .map((group) => {
          const bestFacility = group.facilities
            .slice()
            .sort(
              (left, right) =>
                left.materialPercentage - right.materialPercentage
                || left.sizeId - right.sizeId
                || (popularity.get(right.locationId) ?? 0) - (popularity.get(left.locationId) ?? 0)
                || left.name.localeCompare(right.name),
            )[0];
          const defaultLocationId =
            group.activity === "manufacturing"
              ? stockpile.locations.manufacturing
              : stockpile.locations.reactions;
          const defaultFacility = group.facilities.find(
            (facility) => facility.locationId === defaultLocationId,
          );
          const selected =
            bestFacility.materialPercentage === 0 && defaultFacility !== undefined
              ? defaultFacility
              : bestFacility;
          return [group.key, selected.locationId] as const;
        }),
    );
  }

  const selectedDirectSourceCount = corporationSources.filter((source) => source.selected).length;
  const selectedContainerCount = corporationSources.reduce(
    (total, source) => total + source.containers.filter((container) => container.selected).length,
    0,
  );
  const selectedSourceCount = selectedDirectSourceCount + selectedContainerCount;
  const selectedSourceLabel =
    selectedSourceCount === 0
      ? "No corporation sources selected"
      : `${selectedSourceCount} corporation source${selectedSourceCount === 1 ? "" : "s"} selected`;

  return (
    <>
      <div className={styles.pageIntro}>
        <div>
          <p className="eyebrow">PRODUCTION CONTROL</p>
          <h1>Build plan</h1>
          <p className="mb-4 text-sm text-muted-foreground">
            Turn your project requirements into a clean, actionable production plan.
          </p>
        </div>
      </div>
      <section className="flex min-w-0 flex-col gap-4">
        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <div className="min-w-0">
              <p className={styles.panelKicker}>01 / DESTINATIONS</p>
              <h2>Stockpiles</h2>
              <p className={styles.panelDescription}>
                Define what you want to stock and where each independent build plan finishes.
              </p>
            </div>
            <div className="mb-2 flex flex-wrap justify-end gap-2">
              <input
                key={planImportInputKey}
                id="planner-plan-import"
                className="hidden"
                type="file"
                accept="application/json,.json"
                onChange={(event) => void importPlan(event)}
              />
              <Button
                type="button"
                variant="outline"
                onClick={exportPlan}
                disabled={stockpiles.length === 0}
              >
                <Download data-icon="inline-start" aria-hidden="true" />
                Export plan
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => document.getElementById("planner-plan-import")?.click()}
              >
                <Upload data-icon="inline-start" aria-hidden="true" />
                Import plan
              </Button>
              <Button type="button" onClick={openNewStockpile}>
                <Plus data-icon="inline-start" aria-hidden="true" />
                Add new Stock location
              </Button>
            </div>
          </div>
          <div className="grid min-w-0 gap-3">
            {stockpiles.length === 0 ? (
              <Empty>
                <EmptyDescription>Add a stock location to begin your plan.</EmptyDescription>
              </Empty>
            ) : (
              stockpiles.map((stockpile) => (
                <PlannerStockpileSummary
                  key={`${stockpile.id}:${stockpileImportRevision}`}
                  stockpile={stockpile}
                  locationNamesById={plannerLocationNames}
                  onEditDetails={() => {
                    openStockpileDetails(stockpile);
                  }}
                  onEditItems={() => {
                    openStockpileItems(stockpile);
                  }}
                  onRemove={() => {
                    requestStockpileRemoval(stockpile);
                  }}
                  onActiveChange={(isActive) => {
                    setPendingStockpileActiveState(stockpile.id, isActive);
                    markPlannerRequestPending();
                    startTransition(() => {
                      setStockpiles((current) =>
                        current.map((existing) =>
                          existing.id === stockpile.id ? { ...existing, isActive } : existing,
                        ),
                      );
                    });
                  }}
                />
              ))
            )}
          </div>
          <PlannerValuationSettings
            marketId={valuationMarketId}
            cloneState={valuationCloneState}
            disabled={isPlanLoading}
            onMarketChange={setValuationMarketId}
            onCloneChange={setValuationCloneState}
          />
          <div className="flex flex-wrap items-center gap-4 border-t pt-4 sm:justify-between">
            <PlannerOptionSwitch
              ariaLabel="Include assets"
              checked={includeStock}
              onCheckedChange={setIncludeStock}
              onPending={(checked) => {
                markFingerprintPending("includeStock", checked);
              }}
            >
              Include selected assets
            </PlannerOptionSwitch>
            <PlannerOptionSwitch
              ariaLabel="Simulate surplus items"
              checked={simulateSurplus}
              onCheckedChange={setSimulateSurplus}
              onPending={(checked) => {
                markFingerprintPending("simulateSurplus", checked);
              }}
            >
              Simulate surplus items
            </PlannerOptionSwitch>
            <PlannerOptionSwitch
              ariaLabel="Allow inter-stockpile hauling"
              checked={allowInterStockpileHauling}
              onCheckedChange={setAllowInterStockpileHauling}
              onPending={(checked) => {
                markFingerprintPending("allowInterStockpileHauling", checked);
              }}
            >
              Allow inter-stockpile hauling
            </PlannerOptionSwitch>
            <PlannerOptionSwitch
              ariaLabel="Only include BPs I own"
              checked={onlyIncludeTakeAccessAssets}
              onCheckedChange={setOnlyIncludeTakeAccessAssets}
              onPending={(checked) => {
                markFingerprintPending("onlyIncludeTakeAccessAssets", checked);
              }}
            >
              Only include BPs I own
            </PlannerOptionSwitch>
            <span className="text-sm text-muted-foreground">{selectedSourceLabel}</span>
            <Button
              className="flex-1 sm:flex-0"
              type="button"
              variant="outline"
              nativeButton={false}
              render={<NoPrefetchLink href="/corp-hangars" />}
            >
              <Settings2 data-icon="inline-start" aria-hidden="true" />
              Edit sources
            </Button>
            <Button
              className="flex-1 sm:flex-0"
              type="button"
              variant="outline"
              disabled={excludedLocationIds.length === 0}
              onClick={() => {
                setIsExcludedLocationsModalOpen(true);
              }}
            >
              Excluded asset locations ({excludedLocationIds.length})
            </Button>
            {isAuthenticated && simulationCharactersLoaded && (
              <PlannerOptionSwitch
                ariaLabel="Schedule activities"
                checked={scheduleActivities}
                onCheckedChange={setScheduleActivities}
                onPending={() => {
                  setSimulationFingerprintWorking("planner", true);
                }}
              >
                Schedule activities
              </PlannerOptionSwitch>
            )}
            {isAuthenticated
              && simulationCharactersLoadError?.key === simulationCharactersLoadKey && (
                <Alert className="w-full basis-full">
                  <AlertTitle>Scheduling unavailable</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{simulationCharactersLoadError.message}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSimulationCharactersLoadAttempt((attempt) => attempt + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
            <div className="ml-auto grid w-full grid-cols-1 gap-2 sm:w-auto">
              <PlannerSimulateButton
                stockpiles={stockpiles}
                disabled={isPlanLoading || !simulationStateLoaded}
                isLoading={isPlanLoading}
                onClick={() => {
                  void submitPlan(new Set(excludedLocationIds));
                }}
              />
            </div>
          </div>
        </div>
      </section>
      <PlannerStockpileDetailsDialog
        key={`details-${editingStockpile?.id ?? "new-stockpile"}`}
        stockpile={editingStockpile}
        open={stockpileEditorMode === "details"}
        activityLocations={activityLocationOptions}
        stockLocations={stockLocationOptions}
        locationsLoading={!areLocalLocationOptionsLoaded || !areStructuresLoaded}
        locationsError={locationOptionsLoadError}
        productionGroups={productionGroupOptions}
        onAutoAssign={autoAssignGroupFacilities}
        onOpenChange={(open) => {
          if (!open) closeStockpileEditor();
        }}
        onSave={saveStockpile}
      />
      <PlannerStockpileItemsDialog
        key={`items-${editingStockpile?.id ?? "new-stockpile"}`}
        stockpile={editingStockpile}
        open={stockpileEditorMode === "items"}
        language={language}
        onOpenChange={(open) => {
          if (!open) closeStockpileEditor();
        }}
        onSave={saveStockpile}
      />
      <form
        className="hidden"
        onSubmit={(event) => {
          event.preventDefault();
          void submitPlan(new Set(excludedLocationIds));
        }}
      >
        <div className={styles.workspaceGrid}>
          <div className={styles.panel}>
            <div className={styles.panelHeader}>
              <div>
                <p className={styles.panelKicker} ref={requirementsHeaderRef}>
                  01 / REQUIREMENTS
                </p>
                <h2>Build list</h2>
              </div>
              <Button
                variant="outline"
                onClick={() => {
                  setIsPasteModalOpen(true);
                }}
              >
                <Clipboard data-icon="inline-start" aria-hidden="true" />
                <span>Paste list</span>
              </Button>
              <Button
                variant="outline"
                onClick={() => void copyBuildList()}
                disabled={items.length === 0}
              >
                <CopyIcon data-icon="inline-start" aria-hidden="true" />
                <span>Copy list</span>
              </Button>
              {items.some((item) => item.fromCompression) && (
                <Button variant="outline" onClick={removeCompressionItems}>
                  <X data-icon="inline-start" aria-hidden="true" />
                  <span>Remove Compression</span>
                </Button>
              )}
              <Button variant="destructive" onClick={deleteAllItems} disabled={items.length === 0}>
                <Trash2 data-icon="inline-start" aria-hidden="true" />
                <span>Remove All</span>
              </Button>
            </div>
            <p className={styles.panelDescription}>What are you making?</p>
            <TypeSearch
              language={language}
              placeholder="Search items by name or type ID"
              ariaLabel="Search items by name or type ID"
              onSelect={(item) => {
                setItems((current) => {
                  const existingIndex = current.findIndex(
                    (entry) => entry.typeId === item.typeId && !entry.fromCompression,
                  );
                  const nextItem =
                    existingIndex >= 0
                      ? { ...current[existingIndex], quantity: current[existingIndex].quantity + 1 }
                      : {
                          ...item,
                          categoryName: "Unknown",
                          quantity: 1,
                          me: 0,
                          te: 0,
                          fromCompression: false,
                        };
                  return [nextItem, ...current.filter((_, index) => index !== existingIndex)];
                });
              }}
            />
            <div className={styles.tableHead} ref={buildListHeaderRef}>
              <ScrollTopButton targetRef={requirementsHeaderRef} headerRef={buildListHeaderRef} />
              <span>Quantity</span>
              <span>ME</span>
              <span>TE</span>
              <span />
            </div>
            {items.length === 0 ? (
              <Empty className={styles.emptyBuildList}>
                <EmptyDescription>
                  Search for an item above to start your build list.
                </EmptyDescription>
              </Empty>
            ) : (
              items.map((item, index) => (
                <div className={styles.itemRow} key={`${item.typeId}-${item.fromCompression}`}>
                  <div className={styles.buildItemIdentity}>
                    <TypeIdentity
                      name={item.name}
                      typeId={item.typeId}
                      variation={
                        item.iconCategory === "bpo"
                          ? "bp"
                          : item.iconCategory === "bpc" || item.iconCategory === "reactionformula"
                            ? "bpc"
                            : "icon"
                      }
                    />
                    {item.fromCompression && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Badge
                              variant="default"
                              aria-label="Will be reprocessed using the selected refinery settings"
                            >
                              <Minimize2 aria-hidden="true" />
                              <span>Reprocess</span>
                            </Badge>
                          }
                        />
                        <TooltipContent>
                          Will be reprocessed using the selected refinery settings
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                  <Label className={`${styles.itemField} ${styles.quantityField}`}>
                    <span>Quantity</span>
                    <Input
                      className="text-right"
                      aria-label={`${item.name} quantity`}
                      type="number"
                      min="1"
                      step="1"
                      value={item.quantity}
                      onChange={(event) => {
                        setItems(
                          items.map((entry, itemIndex) =>
                            itemIndex === index
                              ? { ...entry, quantity: Math.max(1, Number(event.target.value) || 1) }
                              : entry,
                          ),
                        );
                      }}
                    />
                  </Label>
                  <Label className={`${styles.itemField} ${styles.meField}`}>
                    <span>ME</span>
                    <Input
                      className="text-right"
                      aria-label={`${item.name} material efficiency`}
                      type="number"
                      min="0"
                      max="10"
                      step="1"
                      value={item.me}
                      onChange={(event) => {
                        setItems(
                          items.map((entry, itemIndex) =>
                            itemIndex === index
                              ? {
                                  ...entry,
                                  me: Math.min(10, Math.max(0, Number(event.target.value) || 0)),
                                }
                              : entry,
                          ),
                        );
                      }}
                    />
                  </Label>
                  <Label className={`${styles.itemField} ${styles.teField}`}>
                    <span>TE</span>
                    <Input
                      className="text-right"
                      aria-label={`${item.name} time efficiency`}
                      type="number"
                      min="0"
                      max="20"
                      step="1"
                      value={item.te}
                      onChange={(event) => {
                        setItems(
                          items.map((entry, itemIndex) =>
                            itemIndex === index
                              ? {
                                  ...entry,
                                  te: Math.min(20, Math.max(0, Number(event.target.value) || 0)),
                                }
                              : entry,
                          ),
                        );
                      }}
                    />
                  </Label>
                  <Button
                    variant="destructive"
                    size="icon-sm"
                    aria-label={`Remove ${item.name}`}
                    onClick={() => {
                      setItems(items.filter((_, itemIndex) => itemIndex !== index));
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              ))
            )}
            <div className={styles.planOptions}>
              {sharedLocationOptions.length > 0 ? (
                <>
                  <Label>
                    <div className={`${styles.planOptionHeader} text-xs`}>
                      <span>MANUFACTURING LOCATION</span>
                      <span className={styles.planOptionBonus}>
                        MANUFACTURING ME{" "}
                        {selectedManufacturingLocation
                          ? `${selectedManufacturingLocation.baseManufacturingMe.toFixed(1)}%`
                          : "0.0%"}
                      </span>
                    </div>
                    <Select
                      value={String(locations.manufacturing)}
                      onValueChange={(value) => {
                        if (value) updateLocations({ manufacturing: Number(value) });
                      }}
                      items={sharedLocationOptions.map((location) => ({
                        value: String(location.locationId),
                        label: `${location.name} (${location.baseManufacturingMe.toFixed(1)}%)`,
                      }))}
                    >
                      <SelectTrigger
                        className={styles.locationSelectTrigger}
                        aria-label="Build location"
                      >
                        <SelectValue className={styles.locationSelectValue}>
                          <span className={styles.locationSelectName}>
                            {selectedManufacturingLocation?.name ?? "Select build location"}
                          </span>
                          <span className={styles.locationSelectYield}>
                            {selectedManufacturingLocation
                              ? `${selectedManufacturingLocation.baseManufacturingMe.toFixed(1)}%`
                              : "0.0%"}
                          </span>
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {sharedLocationOptions
                            .slice()
                            .sort(
                              (left, right) =>
                                left.baseManufacturingMe - right.baseManufacturingMe
                                || left.name.localeCompare(right.name),
                            )
                            .map((location) => (
                              <SelectItem
                                value={String(location.locationId)}
                                key={`manufacturing-${location.locationId}`}
                                className={styles.locationSelectItem}
                              >
                                <span className={styles.locationOptionName}>{location.name}</span>
                                <span className={styles.locationOptionYield}>
                                  {location.baseManufacturingMe.toFixed(1)}%
                                </span>
                              </SelectItem>
                            ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Label>
                  <Label>
                    <div className={`${styles.planOptionHeader} text-xs`}>
                      <span>REACTION LOCATION</span>
                    </div>
                    <Select
                      value={String(locations.reactions)}
                      onValueChange={(value) => {
                        if (value) updateLocations({ reactions: Number(value) });
                      }}
                      items={sharedLocationOptions.map((location) => ({
                        value: String(location.locationId),
                        label: location.name,
                      }))}
                    >
                      <SelectTrigger
                        className={styles.locationSelectTrigger}
                        aria-label="Reaction location"
                      >
                        <SelectValue className={styles.locationSelectValue}>
                          <span className={styles.locationSelectName}>
                            {selectedReactionLocation?.name ?? "Select reaction location"}
                          </span>
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {sharedLocationOptions
                            .slice()
                            .sort((left, right) => left.name.localeCompare(right.name))
                            .map((location) => (
                              <SelectItem
                                value={String(location.locationId)}
                                key={`reaction-${location.locationId}`}
                                className={styles.locationSelectItem}
                              >
                                <span className={styles.locationOptionName}>{location.name}</span>
                              </SelectItem>
                            ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Label>
                </>
              ) : (
                <Alert className={styles.locationAlert}>
                  <Info className={styles.locationAlertIcon} aria-hidden="true" />
                  <div className={styles.locationAlertContent}>
                    <AlertTitle>No build or reaction locations available.</AlertTitle>
                    <AlertDescription>
                      Optionally add structures on the{" "}
                      <NoPrefetchLink href="/structures">Structures</NoPrefetchLink> page or{" "}
                      <EveAuthorizationWarning href="/api/auth/eve/start">
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          className="inline h-auto p-0 align-baseline font-normal"
                        >
                          add character(s) via ESI
                        </Button>
                      </EveAuthorizationWarning>{" "}
                      to improve plan results.
                    </AlertDescription>
                  </div>
                </Alert>
              )}
              {activeCharacterNamesById.size > 0 && (
                <Label>
                  <div className={`${styles.planOptionHeader} text-xs`}>
                    <span>INDUSTRY SKILLS</span>
                    <span className={styles.planOptionBonus}>
                      REACTION TE -{reactionSkillBonus(planningCharacterId).toFixed(1)}%
                    </span>
                  </div>
                  <Select
                    value={planningCharacterId === undefined ? "" : String(planningCharacterId)}
                    onValueChange={(value) => {
                      if (value) setPlanningCharacterId(Number(value));
                    }}
                  >
                    <SelectTrigger
                      className={styles.locationSelectTrigger}
                      aria-label="Industry skills character"
                    >
                      <SelectValue>
                        <span className={styles.locationSelectName}>
                          {activeCharacterNamesById.get(planningCharacterId ?? -1)
                            ?? "Select character"}
                        </span>
                        <span className={styles.locationSelectYield}>
                          -{reactionSkillBonus(planningCharacterId).toFixed(1)}%
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {[...activeCharacterNamesById.entries()].map(
                          ([characterId, characterName]) => (
                            <SelectItem key={characterId} value={String(characterId)}>
                              <span className={styles.locationOptionName}>{characterName}</span>
                              <span className={styles.locationOptionYield}>
                                -{reactionSkillBonus(characterId).toFixed(1)}%
                              </span>
                            </SelectItem>
                          ),
                        )}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Label>
              )}
              <PlannerOptionSwitch
                ariaLabel="Include assets"
                checked={includeStock}
                onCheckedChange={setIncludeStock}
                onPending={(checked) => {
                  markFingerprintPending("includeStock", checked);
                }}
                className={styles.checkboxOption}
                switchAfterChildren
              >
                <div className={`${styles.planOptionHeader} text-xs`}>
                  <span>INCLUDE SELECTED ASSETS</span>
                </div>
              </PlannerOptionSwitch>
              <div className={styles.checkboxOption}>
                <div className={`${styles.planOptionHeader} text-xs`}>
                  <span>PLANNING SOURCES</span>
                  <NoPrefetchLink href="/assets" className="text-primary">
                    Edit
                  </NoPrefetchLink>
                </div>
                <span className="text-sm text-muted-foreground">{selectedSourceLabel}</span>
              </div>
              <div className={styles.excludedLocationsControl}>
                <div className={`${styles.planOptionHeader} text-xs`}>
                  <span>EXCLUDED LOCATIONS</span>
                </div>
                <div className={styles.excludedLocationsActions}>
                  <Button
                    disabled={excludedLocationIds.length === 0}
                    onClick={() => {
                      setIsExcludedLocationsModalOpen(true);
                    }}
                  >
                    {excludedLocationIds.length}
                  </Button>
                  <div className="ml-auto flex gap-2">
                    <Button
                      disabled={excludedLocationIds.length === 0}
                      onClick={() => {
                        setIsExcludedLocationsModalOpen(true);
                      }}
                    >
                      View
                    </Button>
                    <Button
                      disabled={excludedLocationIds.length === 0 || isPlanLoading}
                      onClick={() => {
                        setIsClearExcludedLocationsDialogOpen(true);
                      }}
                    >
                      Clear all
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </form>
      {isPasteModalOpen && (
        <PasteListDialog
          language={language}
          currentItems={items}
          onCancel={() => {
            setIsPasteModalOpen(false);
          }}
          onImport={(pastedItems) => {
            setItems((current) =>
              reconcilePasteListItems(
                current,
                pastedItems,
                (item) => ({
                  ...item,
                  categoryName: "Unknown",
                  quantity: item.quantity ?? 1,
                  me: 0,
                  te: 0,
                  fromCompression: false,
                  isIncluded: true,
                }),
              ),
            );
            setIsPasteModalOpen(false);
          }}
        />
      )}
      {isExcludedLocationsModalOpen && (
        <ExcludedLocationsModal
          locationIds={excludedLocationIds}
          locationNamesById={
            new Map([
              ...locationOptions.map((option) => [option.locationId, option.name] as const),
              ...cachedAssetLocations.map(
                (location) => [location.locationId, location.name] as const,
              ),
              ...stock.flatMap((item) => {
                const locationId = getStockLocationId(item);
                return locationId !== undefined && item.sourceLocationName
                  ? [[locationId, item.sourceLocationName] as const]
                  : [];
              }),
            ])
          }
          isLoading={isPlanLoading}
          onRemove={(locationId) => void removeExcludedLocation(locationId)}
          onClearAll={() => {
            setIsClearExcludedLocationsDialogOpen(true);
          }}
          onSave={() => {
            setIsExcludedLocationsModalOpen(false);
          }}
          onCancel={() => {
            setIsExcludedLocationsModalOpen(false);
          }}
        />
      )}
      <AlertDialog open={isDeleteAllDialogOpen} onOpenChange={setIsDeleteAllDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove all build-list items?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove every item from the current build list. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDeleteAllItems}>
              Remove All
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={isClearExcludedLocationsDialogOpen}
        onOpenChange={setIsClearExcludedLocationsDialogOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear excluded locations?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove all excluded locations and recalculate the plan. This action cannot
              be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                setIsClearExcludedLocationsDialogOpen(false);
              }}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isPlanLoading}
              onClick={() => {
                setIsClearExcludedLocationsDialogOpen(false);
                void clearExcludedLocations();
              }}
            >
              Remove All
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={stockpilePendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setStockpilePendingRemoval(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove stockpile?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove {stockpilePendingRemoval?.name ?? "this stockpile"} and its item
              list. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmStockpileRemoval}>
              Remove stockpile
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <SimulationResults
        schedulingAvailable={isAuthenticated && simulationCharactersLoaded}
        result={simulationResult}
        directStockpileItemTypeIds={directStockpileItemTypeIds}
        status={planStatus}
        stock={stock}
        visibleReactionFormulaStock={visibleReactionFormulaStock}
        visibleBlueprintStock={blueprintCountStock}
        industryJobs={jobs?.jobs}
        marketBuyOrderQuantities={clientAssets?.marketBuyOrderQuantities}
        locationNamesById={plannerLocationNames}
        locationSystemIdsById={plannerLocationSystemIds}
        systemNamesById={plannerSystemNames}
        reactionMaterialBonusesByLocation={simulationReactionMaterialBonuses(locationOptions)}
        characterNamesById={characterNamesById}
        characterStatuses={characterStatuses}
        slotUsage={jobs?.slotUsage}
        jobsLastUpdated={jobs?.lastUpdated}
        corporationNamesById={corporationNamesById}
        stockpileNamesById={new Map(stockpiles.map((stockpile) => [stockpile.id, stockpile.name]))}
        stockpileLocations={stockpileLocations}
        haulExclusions={simulationHaulExclusions}
        preservedHaulTasks={simulationPreservedHaulTasks}
        isLoading={isPlanLoading}
        onClearHaulExclusions={clearSimulationHaulExclusions}
        onExcludeLocation={excludeSimulationLocation}
        onHaulExclusionsChange={updateSimulationHaulExclusions}
      />
    </>
  );
}

export default Planner;

function PlannerStockpileSummary({
  stockpile,
  locationNamesById,
  onEditDetails,
  onEditItems,
  onRemove,
  onActiveChange,
}: {
  stockpile: ClientPlanStockpile;
  locationNamesById: Map<number, string>;
  onEditDetails: () => void;
  onEditItems: () => void;
  onRemove: () => void;
  onActiveChange: (isActive: boolean) => void;
}) {
  const [pendingActiveChange, setPendingActiveChange] = useState<{
    from: boolean;
    to: boolean;
  } | null>(null);
  const locationName = (locationId: number) =>
    locationNamesById.get(locationId) ?? String(locationId);
  const isActive = stockpile.isActive !== false;
  const displayedActive =
    pendingActiveChange?.from === isActive ? pendingActiveChange.to : isActive;
  const productAvatarItems = stockpile.items.slice(0, 5);
  const remainingProductCount = stockpile.items.length - productAvatarItems.length;
  const disabledItemTypeCount = stockpile.items.filter((item) => item.isIncluded === false).length;

  return (
    <article
      className={cn("grid min-w-0 gap-3 border p-4", stockpile.isActive === false && "opacity-60")}
    >
      <div className="flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-start">
        <div className="flex min-w-0 flex-1 flex-row items-center gap-3">
          <Tooltip>
            <TooltipTrigger
              render={
                <Switch
                  aria-label={`Toggle ${stockpile.name}`}
                  checked={displayedActive}
                  onCheckedChange={(nextActive) => {
                    setPendingActiveChange({ from: displayedActive, to: nextActive });
                    onActiveChange(nextActive);
                  }}
                />
              }
            />
            <TooltipContent>Include this Stockpile?</TooltipContent>
          </Tooltip>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="truncate text-base font-medium">{stockpile.name}</h3>
              {stockpile.kind === "special" && <Badge variant="outline">Special</Badge>}
              {disabledItemTypeCount > 0 && (
                <Badge variant="outline">
                  {disabledItemTypeCount} excluded item{disabledItemTypeCount === 1 ? "" : "s"}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {stockpile.items.length.toLocaleString()} item types,{" "}
              {stockpile.items.reduce((total, item) => total + item.quantity, 0).toLocaleString()}{" "}
              units
            </p>
          </div>
        </div>
        <div className="flex w-full min-w-0 flex-col items-stretch gap-2 sm:w-auto sm:shrink-0 sm:flex-row sm:items-center sm:gap-8">
          <div className="flex w-full flex-col items-center gap-2 sm:w-auto sm:flex-row sm:gap-3">
            <AvatarGroup>
              {productAvatarItems.map((item) => (
                <Avatar
                  key={item.typeId}
                  size="lg"
                  className={cn(item.isIncluded === false && "opacity-50")}
                >
                  <AvatarImage
                    className="bg-muted"
                    src={eveTypeImageUrl(
                      item.typeId,
                      item.iconCategory === "bpc"
                        ? "bpc"
                        : item.iconCategory === "reactionformula"
                          ? "bp"
                          : "icon",
                      64,
                    )}
                    alt={`${item.name} icon${item.isIncluded === false ? ", disabled" : ""}`}
                  />
                  <AvatarFallback>{item.name.slice(0, 2)}</AvatarFallback>
                </Avatar>
              ))}
              {remainingProductCount > 0 && (
                <AvatarGroupCount>+{remainingProductCount}</AvatarGroupCount>
              )}
            </AvatarGroup>
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={onEditItems}
            >
              <ClipboardList data-icon="inline-start" aria-hidden="true" />
              Edit items
            </Button>
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={onEditDetails}
            >
              <Pencil data-icon="inline-start" aria-hidden="true" />
              Edit details
            </Button>
          </div>
          <Button
            type="button"
            variant="destructive"
            size="icon"
            className="self-end sm:self-auto"
            onClick={onRemove}
            aria-label={`Remove ${stockpile.name}`}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-2 text-sm sm:grid-cols-3">
        <div className="min-w-0">
          <span className="block text-xs text-muted-foreground uppercase">Stock destination</span>
          <span className="block truncate">
            {locationNamesById.get(stockpile.locations.stock)
              ?? stockpile.stockLocationName
              ?? String(stockpile.locations.stock)}
          </span>
        </div>
        <div className="min-w-0">
          <span className="block text-xs text-muted-foreground uppercase">Build location</span>
          <span className="block truncate">{locationName(stockpile.locations.manufacturing)}</span>
        </div>
        <div className="min-w-0">
          <span className="block text-xs text-muted-foreground uppercase">Reaction location</span>
          <span className="block truncate">{locationName(stockpile.locations.reactions)}</span>
        </div>
      </div>
    </article>
  );
}

function ExcludedLocationsModal({
  locationIds,
  locationNamesById,
  isLoading,
  onRemove,
  onClearAll,
  onSave,
  onCancel,
}: {
  locationIds: number[];
  locationNamesById: Map<number, string>;
  isLoading: boolean;
  onRemove: (locationId: number) => void;
  onClearAll: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const sortedLocationIds = [...locationIds].sort((leftLocationId, rightLocationId) => {
    const leftName = locationNamesById.get(leftLocationId) ?? String(leftLocationId);
    const rightName = locationNamesById.get(rightLocationId) ?? String(rightLocationId);
    return leftName.localeCompare(rightName, undefined, { sensitivity: "base" });
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className={styles.importModal}>
        <div className={styles.panelHeader}>
          <div>
            <p className={styles.panelKicker}>ASSET FILTER</p>
            <DialogTitle>Excluded locations</DialogTitle>
          </div>
        </div>
        <div className="no-scrollbar max-h-[70vh] overflow-y-auto overscroll-contain">
          <div className={styles.excludedLocationList}>
            {sortedLocationIds.map((locationId) => (
              <div className={styles.excludedLocationRow} key={locationId}>
                <span>{locationNamesById.get(locationId) ?? locationId}</span>
                <button
                  type="button"
                  className={styles.clearExcludedButton}
                  disabled={isLoading}
                  onClick={() => {
                    onRemove(locationId);
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="destructive"
            disabled={isLoading || locationIds.length === 0}
            onClick={onClearAll}
          >
            <Trash2 data-icon="inline-start" aria-hidden="true" />
            Remove All
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Close
          </Button>
          <Button type="button" className="min-w-32" disabled={isLoading} onClick={onSave}>
            <b>→</b>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
