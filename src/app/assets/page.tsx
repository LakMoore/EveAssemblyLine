"use client";

import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { NoPrefetchLink } from "@/components/NoPrefetchLink";
import { useAppLanguage } from "../AppShell";
import {
  deleteStock,
  deleteManualStock,
  clearManualStock,
  isKnownStructureLocation,
  loadStockRecords,
  locationKey,
  mergeKnownStockLocations,
  saveStock,
  stockLocationId,
  type StockRecord,
} from "@/lib/planning/stockStore";
import { loadStructures } from "@/lib/planning/structureStore";
import {
  loadExcludedLocationIds,
  saveExcludedLocationIds,
} from "@/lib/planning/plannerPreferencesStore";
import type { SdeLanguage } from "@/lib/reference/languages";
import { AssemblyLineGroups } from "@/lib/reference/assemblyLineGroups";
import { fetchTypeMetadata } from "@/lib/reference/types";
import {
  filterClientAssetsForPlanning,
  loadClientJobs,
  groupClientAssetsByLocation,
  loadClientAssets,
  loadClientSession,
  type ClientJobsResponse,
} from "@/lib/client/requestCache";
import {
  getIndustryJobMinutesUntil,
  getNextIndustryJobEndTime,
  nextIndustryJobDetail,
} from "@/lib/client/industryJobs";
import { type KnownStructure } from "@/lib/planning/preferences";
import TypeIdentity from "@/components/TypeIdentity/TypeIdentity";
import DialogBody from "@/components/DialogBody";
import ResponsiveDialogDrawer from "@/components/ResponsiveDialogDrawer";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { toast } from "@/components/ui/toast";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import styles from "../page.module.css";
import {
  Atom,
  ArrowRight,
  ChartLine,
  Clipboard,
  ListX,
  MapPinOff,
  Factory,
  FileBox,
  Files,
  Package,
  Plus,
  ShoppingCart,
  X,
} from "lucide-react";
import type { StockItem } from "@/lib/planning/types";
import { volumeForItem } from "@/lib/planning/volume";

type StructureOption = { id: string; name: string };
type SystemOption = { id: number; name: string };
type PasteResult = {
  name: string;
  quantity?: number;
  typeId?: number;
  assembledVolume?: number;
  packagedVolume?: number;
  category?: StockItem["category"];
  assemblyLineGroup?: string;
  error?: string;
};
type StockFilter =
  | { kind: "all" }
  | { kind: "orders" }
  | { kind: "jobs" }
  | { kind: "category" | "market"; value: string };
type AssetTypeFilter = { id: number; name: string };
type StockSort = "alphabetical" | "totalVolume" | "totalCount";
/** A destructive action on the complete manual item list, independent of the active type filter. */
type StockLocationAction = { kind: "clear" | "remove"; location: StockRecord };
const assetTypeIdParam = "typeId";

const stockSortOptions: Array<{ value: StockSort; label: string }> = [
  { value: "alphabetical", label: "Alphabetical" },
  { value: "totalVolume", label: "Total volume" },
  { value: "totalCount", label: "Total count" },
];

const defaultSystems: SystemOption[] = [
  { id: 30000142, name: "Jita" },
  { id: 30000144, name: "Perimeter" },
  { id: 30002187, name: "Amarr" },
  { id: 30002659, name: "Dodixie" },
  { id: 30002053, name: "Hek" },
  { id: 30002510, name: "Rens" },
];

function formatVolume(volume: number) {
  return `${Math.ceil(volume).toLocaleString()} m³`;
}

function stockItemVolume(item: StockItem) {
  return volumeForItem(item);
}

function isBlueprintStockItem(item: StockItem) {
  return item.category === "blueprint";
}

function isActiveProductionItem(item: StockItem) {
  return (
    item.inBuild === true
    && !isBlueprintStockItem(item)
    && (item.industryJobStatus === "active" || item.industryJobStatus === "paused")
  );
}

function stockTotalCount(location: StockRecord) {
  return location.items.reduce((total, item) => total + item.quantity, 0);
}

function stockTotalVolume(location: StockRecord) {
  return location.items.reduce((total, item) => total + stockItemVolume(item), 0);
}

function emptyLocation(system: SystemOption, structure: StructureOption | null): StockRecord {
  return {
    systemId: system.id,
    systemName: system.name,
    structureId: structure?.id ?? null,
    structureName: structure?.name ?? "System assets",
    items: [],
  };
}

function uniqueById<T extends { id: string | number }>(entries: T[]) {
  return [...new Map(entries.map((entry) => [String(entry.id), entry])).values()];
}

/**
 * Persists hydrated stock without saving empty known-structure placeholders over ESI cache.
 * @param records Hydrated local or authorized ESI rows.
 * @param previousRecords Records read before hydration while manual editing is disabled.
 * @param replaceEsi Whether absent cached ESI rows should be removed after an authorized load.
 * @returns Completion of changed-record writes and authorized cache cleanup.
 */
async function persistHydratedStock(
  records: readonly StockRecord[],
  previousRecords: readonly StockRecord[],
  replaceEsi = false,
): Promise<void> {
  const previousByLocation = new Map(
    previousRecords.map((record) => [locationKey(record), record]),
  );
  const currentKeys = new Set(records.map((record) => locationKey(record)));
  await Promise.all([
    ...records.flatMap((record) => {
      const previous = previousByLocation.get(locationKey(record));
      const shouldSave =
        record !== previous
        && (
          record.source === "esi"
          || record.items.length > 0
          || (previous !== undefined && previous.source === undefined)
        );
      return shouldSave ? [saveStock(record)] : [];
    }),
    ...(replaceEsi
      ? previousRecords
          .filter(
            (record) =>
              (record.source === "esi" || record.source === "marketOrder")
              && !currentKeys.has(locationKey(record)),
          )
          .map((record) => deleteStock(record))
      : []),
  ]);
}

export default function StockPage() {
  const { language } = useAppLanguage();
  const [locations, setLocations] = useState<StockRecord[]>([]);
  const [jobs, setJobs] = useState<ClientJobsResponse | null>(null);
  const [selectedAssetTypeId, setSelectedAssetTypeId] = useState<number | null>(null);
  const [viewingFilter, setViewingFilter] = useState<StockFilter>({ kind: "all" });
  const [knownStructures, setKnownStructures] = useState<KnownStructure[]>([]);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [viewing, setViewing] = useState<StockRecord | null>(null);
  const [stockSort, setStockSort] = useState<StockSort>("alphabetical");
  const [pasting, setPasting] = useState<StockRecord | null>(null);
  const [isHydratingVolumes, setIsHydratingVolumes] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingLocationAction, setPendingLocationAction] = useState<StockLocationAction | null>(
    null,
  );
  const [isLocationActionPending, setIsLocationActionPending] = useState(false);
  const [excludedLocationIds, setExcludedLocationIds] = useState<number[]>([]);
  const excludedLocationIdsRef = useRef<number[]>([]);
  const pendingManualOperationsRef = useRef<Promise<void> | null>(null);

  /** Tracks all manual mutations so loading waits for completed writes, including failures. */
  function trackManualOperation(operation: Promise<void>): void {
    pendingManualOperationsRef.current = Promise
      .allSettled([pendingManualOperationsRef.current, operation])
      .then(() => undefined);
  }
  useEffect(() => {
    const handlePopState = () => {
      const value = Number(new URLSearchParams(window.location.search).get(assetTypeIdParam));
      const nextId = Number.isSafeInteger(value) && value > 0 ? value : null;
      setSelectedAssetTypeId(nextId);
    };
    handlePopState();
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  useEffect(() => {
    void loadExcludedLocationIds().then((locationIds) => {
      excludedLocationIdsRef.current = locationIds;
      setExcludedLocationIds(locationIds);
    });
  }, []);

  async function setLocationIncluded(location: StockRecord, included: boolean) {
    const locationId = stockLocationId(location, knownStructures);
    const nextLocationIds = included
      ? excludedLocationIdsRef.current.filter((id) => id !== locationId)
      : [...new Set([...excludedLocationIdsRef.current, locationId])];
    excludedLocationIdsRef.current = nextLocationIds;
    setExcludedLocationIds(nextLocationIds);
    await saveExcludedLocationIds(nextLocationIds);
  }

  useEffect(() => {
    async function loadPageData(loadEsiStock = true, reloadEsiStock = false) {
      setIsHydratingVolumes(true);
      setLoadError(null);
      try {
        const sessionRequest = loadClientSession().catch(() => null);
        await pendingManualOperationsRef.current;
        const [savedRecords, structures] = await Promise.all([
          loadStockRecords(),
          loadStructures(),
        ]);
        const manualRecords = mergeKnownStockLocations(
          savedRecords.filter(
            (record) => record.source !== "esi" && record.source !== "marketOrder",
          ),
          structures,
        );
        setKnownStructures(structures);
        setLocations(manualRecords);
        const hydratedManualRecords = await hydrateVolumes(manualRecords, language);
        await persistHydratedStock(hydratedManualRecords, savedRecords);
        setLocations(hydratedManualRecords);
        setIsHydratingVolumes(false);
        const session = await sessionRequest;
        if (session === null) {
          setLoadError("ESI connection unavailable. Showing manual assets.");
        }
        const isEsiConnected = Boolean(session?.authenticated && session.characters?.length);
        if (!isEsiConnected || !loadEsiStock) {
          setJobs(null);
          return;
        }
        setIsHydratingVolumes(true);
        const [esiData, jobsResponse] = await Promise.all([
          loadClientAssets(language, reloadEsiStock).catch(() => {
            setLoadError("Could not load ESI assets. Showing manual assets.");
            return null;
          }),
          loadClientJobs().catch((): ClientJobsResponse => ({ jobs: [] })),
        ]);
        setJobs(jobsResponse);
        if (esiData === null) return;
        // A paste started before the loading lock must finish saving before this snapshot is read.
        await pendingManualOperationsRef.current;
        const records = await loadStockRecords();
        const filteredEsiData = filterClientAssetsForPlanning(esiData);
        const esiLocations = groupClientAssetsByLocation(filteredEsiData)
          .filter((location) => location.items.length > 0)
          .map((location) => ({
            ...location,
            structureId: location.locationType === "anchored" ? null : String(location.locationId),
            structureName:
              location.locationType === "anchored" ? "\u00abUndocked\u00bb" : location.name,
          }));
        const correctedRecords = mergeKnownStockLocations(records, structures);
        const esiRecords = esiLocations.flatMap((location) => {
          const isAnchored = location.locationType === "anchored";
          const knownStructure = isAnchored
            ? undefined
            : structures.find((structure) => structure.esiStructureId === location.locationId);
          const systemId = location.systemId ?? knownStructure?.systemId;
          if (systemId === undefined) return [];
          return {
            systemId,
            systemName: location.systemName ?? knownStructure?.systemName ?? "Unknown system",
            structureId: isAnchored ? null : String(location.locationId),
            structureName: isAnchored
              ? "\u00abUndocked\u00bb"
              : (knownStructure?.name ?? location.name),
            source: "esi" as const,
            items: location.items,
          };
        });
        const esiKeys = new Set(esiRecords.map((record) => locationKey(record)));
        const isEsiRecord = (record: StockRecord) => record.source === "esi";
        const isMarketOrderRecord = (record: StockRecord) => record.source === "marketOrder";
        const combinedRecords = [
          ...esiRecords,
          ...correctedRecords.filter(
            (record) =>
              !esiKeys.has(locationKey(record))
              && !isEsiRecord(record)
              && !isMarketOrderRecord(record),
          ),
        ];
        const hydratedRecords = await hydrateVolumes(combinedRecords, language);
        const marketOrderQuantities = new Map<number, number>();
        for (const record of hydratedRecords) {
          if (record.source !== "marketOrder") continue;
          for (const item of record.items) {
            marketOrderQuantities.set(
              item.typeId,
              (marketOrderQuantities.get(item.typeId) ?? 0) + item.quantity,
            );
          }
        }
        const recordsWithMarketQuantities = hydratedRecords.map((record) =>
          record.source === "marketOrder"
            ? record
            : {
                ...record,
                items: record.items.map((item) => ({
                  ...item,
                  marketOrderQuantity: marketOrderQuantities.get(item.typeId),
                })),
              },
        );
        const sortedHydratedRecords = [...recordsWithMarketQuantities].sort((left, right) =>
          left.systemName.localeCompare(right.systemName),
        );
        setLocations(sortedHydratedRecords);
        setViewing((current) => {
          if (!current) return current;
          return (
            sortedHydratedRecords.find((record) => locationKey(record) === locationKey(current))
            ?? current
          );
        });
        await persistHydratedStock(recordsWithMarketQuantities, records, true);
      }
      catch {
        setLoadError(
          "Could not load or save asset locations. Previously loaded assets remain visible.",
        );
      }
      finally {
        setIsHydratingVolumes(false);
      }
    }
    void loadPageData(true, false);
    const handleRefresh = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          rateLimitedUntil?: string | null;
        }>
      ).detail;
      if (detail.rateLimitedUntil) return;
      void loadPageData(true, false);
    };
    const handleCorporationSettingsChanged = () => {
      void loadPageData(true, false);
    };
    window.addEventListener("assembly-line-esi-refreshed", handleRefresh);
    window.addEventListener(
      "assembly-line-corporation-settings-changed",
      handleCorporationSettingsChanged,
    );
    return () => {
      window.removeEventListener("assembly-line-esi-refreshed", handleRefresh);
      window.removeEventListener(
        "assembly-line-corporation-settings-changed",
        handleCorporationSettingsChanged,
      );
    };
  }, [language]);

  useEffect(() => {
    if (!isAddOpen && !viewing && !pasting) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isAddOpen, pasting, viewing]);

  function updateAssetTypeUrl(typeId: number | null) {
    const url = new URL(window.location.href);
    if (typeId === null) url.searchParams.delete(assetTypeIdParam);
    else url.searchParams.set(assetTypeIdParam, String(typeId));
    window.history.replaceState({}, "", url);
  }

  const sortedLocations = [...locations].sort((left, right) => {
    if (stockSort === "totalVolume") return stockTotalVolume(right) - stockTotalVolume(left);
    if (stockSort === "totalCount") return stockTotalCount(right) - stockTotalCount(left);
    return `${left.systemName} ${left.structureName}`.localeCompare(
      `${right.systemName} ${right.structureName}`,
    );
  });
  const assetTypeOptions = uniqueById(
    locations.flatMap((location) =>
      location.items.map((item) => ({ id: item.typeId, name: item.name })),
    ),
  ).sort((left, right) => left.name.localeCompare(right.name));
  const assetTypeNames = assetTypeOptions.map((option) => option.name);
  const selectedAssetType =
    assetTypeOptions.find((option) => option.id === selectedAssetTypeId) ?? null;
  const assetTypeFilter: AssetTypeFilter | null =
    selectedAssetTypeId === null
      ? null
      : {
          id: selectedAssetTypeId,
          name: selectedAssetType?.name ?? `Type ID ${selectedAssetTypeId}`,
        };
  const itemsForLocation = (location: StockRecord) =>
    assetTypeFilter === null
      ? location.items
      : location.items.filter((item) => item.typeId === assetTypeFilter.id);
  const visibleLocations = sortedLocations.filter(
    (location) => assetTypeFilter === null || itemsForLocation(location).length > 0,
  );
  async function addLocation(location: StockRecord) {
    if (locations.some((current) => locationKey(current) === locationKey(location))) {
      setIsAddOpen(false);
      return;
    }
    await saveStock(location);
    setLocations((current) =>
      [...current, location].sort((left, right) => left.systemName.localeCompare(right.systemName)),
    );
    setIsAddOpen(false);
  }

  async function updateLocation(record: StockRecord) {
    await saveStock(record);
    setLocations((current) =>
      current.map((location) =>
        locationKey(location) === locationKey(record) ? record : location,
      ),
    );
    setPasting(null);
  }

  /** Clears the complete manual item list while retaining the nominated location. */
  async function clearLocationItems(location: StockRecord): Promise<void> {
    await pendingManualOperationsRef.current;
    await clearManualStock(location);
    const clearedLocation: StockRecord = { ...location, items: [] };
    setLocations((current) =>
      current.map((entry) =>
        locationKey(entry) === locationKey(location) ? clearedLocation : entry,
      ),
    );
    setViewing((current) =>
      current && locationKey(current) === locationKey(location) ? clearedLocation : current,
    );
  }

  /** Removes a station or system nomination and its manual items, never a known structure. */
  async function removeLocation(location: StockRecord): Promise<void> {
    if (isKnownStructureLocation(location, knownStructures)) return;
    await pendingManualOperationsRef.current;
    await deleteManualStock(location);
    setLocations((current) =>
      current.filter((entry) => locationKey(entry) !== locationKey(location)),
    );
    setViewing((current) =>
      current && locationKey(current) === locationKey(location) ? null : current,
    );
    setPasting((current) =>
      current && locationKey(current) === locationKey(location) ? null : current,
    );
  }

  /** Applies the confirmed operation and keeps the dialog open until its storage write completes. */
  function confirmLocationAction(): void {
    if (!pendingLocationAction || isLocationActionPending || isHydratingVolumes) return;
    const currentLocation = locations.find(
      (location) => locationKey(location) === locationKey(pendingLocationAction.location),
    );
    if (
      !currentLocation
      || currentLocation.source !== undefined
      || (
        pendingLocationAction.kind === "remove"
        && isKnownStructureLocation(currentLocation, knownStructures)
      )
    ) {
      setPendingLocationAction(null);
      toast.add({
        description: "This location is no longer available for that manual action.",
        type: "error",
      });
      return;
    }
    setIsLocationActionPending(true);
    const operation =
      pendingLocationAction.kind === "clear"
        ? clearLocationItems(currentLocation)
        : removeLocation(currentLocation);
    trackManualOperation(operation);
    void operation
      .then(
        () => {
          setPendingLocationAction(null);
        },
        () => {
          toast.add({
            description:
              pendingLocationAction.kind === "clear"
                ? "Could not clear this item list."
                : "Could not remove this asset location.",
            type: "error",
          });
        },
      )
      .finally(() => {
        setIsLocationActionPending(false);
      });
  }

  function openItems(location: StockRecord, filter: StockFilter = { kind: "all" }) {
    setViewing(location);
    setViewingFilter(filter);
  }

  return (
    <>
      <div className={styles.pageIntro}>
        <div>
          <p className="eyebrow">WORKSPACE / INVENTORY</p>
          <h1>Assets</h1>
          <p className={styles.subtitle}>Track available materials and components by location.</p>
        </div>
        <Button
          type="button"
          disabled={isHydratingVolumes}
          onClick={() => {
            setIsAddOpen(true);
          }}
        >
          <Plus data-icon="inline-start" />
          Add location
        </Button>
      </div>
      {loadError && (
        <Alert>
          <AlertTitle>Assets unavailable</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <p className={styles.panelKicker}>01 / LOCATIONS</p>
            <h2>Asset locations</h2>
          </div>
          <div className={styles.locationControls}>
            <Label>
              <span>FILTER BY TYPE</span>
              <div className="min-w-48">
                <Combobox
                  items={assetTypeNames}
                  value={selectedAssetType?.name ?? null}
                  onValueChange={(value) => {
                    const nextId =
                      assetTypeOptions.find((option) => option.name === value)?.id ?? null;
                    setSelectedAssetTypeId(nextId);
                    updateAssetTypeUrl(nextId);
                  }}
                >
                  <ComboboxInput
                    placeholder="Search asset types"
                    aria-label="Filter locations by asset type"
                    showClear
                  />
                  <ComboboxContent>
                    <ComboboxEmpty>No matching asset types.</ComboboxEmpty>
                    <ComboboxList>
                      <ComboboxCollection>
                        {(option: string) => (
                          <ComboboxItem key={option} value={option}>
                            {option}
                          </ComboboxItem>
                        )}
                      </ComboboxCollection>
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
              </div>
            </Label>
            <Label>
              <span>SORT</span>
              <Select
                value={stockSort}
                onValueChange={(value) => {
                  if (value !== null) setStockSort(value);
                }}
                items={stockSortOptions}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {stockSortOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Label>
            <Label className="self-center text-xs text-muted-foreground">
              {selectedAssetTypeId === null
                ? `${locations.length} location${locations.length !== 1 ? "s" : ""}`
                : `${visibleLocations.length} of ${locations.length} location${locations.length !== 1 ? "s" : ""}`}
            </Label>
          </div>
        </div>
        {locations.length === 0 ? (
          <Empty className={styles.emptyBuildList}>
            <EmptyDescription>
              {isHydratingVolumes
                ? "Loading asset locations..."
                : "No asset locations yet. Add a location to begin tracking items."}
            </EmptyDescription>
          </Empty>
        ) : visibleLocations.length === 0 ? (
          <Empty className={styles.emptyBuildList}>
            <EmptyDescription>No locations contain the selected asset type.</EmptyDescription>
          </Empty>
        ) : (
          <div className={styles.stockCardGrid}>
            {visibleLocations.map((location) => {
              return (
                <StockLocationCard
                  key={locationKey(location)}
                  location={location}
                  locationId={stockLocationId(location, knownStructures)}
                  items={itemsForLocation(location)}
                  isVolumesLoading={isHydratingVolumes}
                  isReadOnly={isHydratingVolumes}
                  canRemoveLocation={!isKnownStructureLocation(location, knownStructures)}
                  isIncluded={
                    !excludedLocationIds.includes(stockLocationId(location, knownStructures))
                  }
                  onView={openItems}
                  onPaste={() => {
                    setPasting(location);
                  }}
                  onClearItems={() => {
                    setPendingLocationAction({ kind: "clear", location });
                  }}
                  onRemove={() => {
                    setPendingLocationAction({ kind: "remove", location });
                  }}
                  onIncludeChange={(included) => void setLocationIncluded(location, included)}
                />
              );
            })}
          </div>
        )}
      </section>
      <AlertDialog
        open={pendingLocationAction !== null}
        onOpenChange={(open) => {
          if (!open && !isLocationActionPending) setPendingLocationAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingLocationAction?.kind === "clear" ? "Clear all items?" : "Remove location?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingLocationAction?.kind === "clear"
                ? `Delete all manual items at "${pendingLocationAction.location.structureName}" in ${pendingLocationAction.location.systemName}. The location will be kept.`
                : `Remove "${pendingLocationAction?.location.structureName ?? "this location"}" and its manual item list. This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isLocationActionPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isHydratingVolumes || isLocationActionPending}
              onClick={confirmLocationAction}
            >
              {isLocationActionPending
                ? "Updating..."
                : pendingLocationAction?.kind === "clear"
                  ? "Clear items"
                  : "Remove location"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {isAddOpen && (
        <AddLocationModal
          language={language}
          isReadOnly={isHydratingVolumes}
          knownStructures={knownStructures}
          existingLocations={locations}
          onCancel={() => {
            setIsAddOpen(false);
          }}
          onAdd={(location) => {
            const operation = addLocation(location);
            trackManualOperation(operation);
            void operation.catch(() => {
              toast.add({ description: "Could not add this asset location.", type: "error" });
            });
          }}
        />
      )}
      {viewing && (
        <ViewItemsModal
          location={viewing}
          locationId={stockLocationId(viewing, knownStructures)}
          jobs={jobs}
          filter={viewingFilter}
          assetTypeFilter={assetTypeFilter}
          onFilterChange={setViewingFilter}
          onClearAssetTypeFilter={() => {
            setSelectedAssetTypeId(null);
            updateAssetTypeUrl(null);
          }}
          onCancel={() => {
            setViewing(null);
          }}
        />
      )}
      {pasting && (
        <StockPasteModal
          language={language}
          location={pasting}
          isReadOnly={isHydratingVolumes}
          onCancel={() => {
            setPasting(null);
          }}
          onPending={trackManualOperation}
          onImport={(items) => updateLocation({ ...pasting, items })}
        />
      )}
    </>
  );
}

function AddLocationModal({
  language,
  isReadOnly,
  knownStructures,
  existingLocations,
  onCancel,
  onAdd,
}: {
  language: SdeLanguage;
  isReadOnly: boolean;
  knownStructures: KnownStructure[];
  existingLocations: StockRecord[];
  onCancel: () => void;
  onAdd: (location: StockRecord) => void;
}) {
  const [systemName, setSystemName] = useState("");
  const [system, setSystem] = useState(defaultSystems[0]);
  const [suggestions, setSuggestions] = useState<SystemOption[]>(defaultSystems);
  const [isOpen, setIsOpen] = useState(false);
  const [structures, setStructures] = useState<StructureOption[]>([]);
  const [structureId, setStructureId] = useState("system");
  const systemAnchor = useComboboxAnchor();

  useEffect(() => {
    const controller = new AbortController();
    const localStructures = knownStructures
      .filter((structure) => structure.systemId === system.id)
      .map((structure) => ({
        id: String(structure.esiStructureId ?? structure.id),
        name: structure.name,
      }));
    fetch(
      `/api/reference/structures?systemId=${system.id}&language=${language}`,
      {
        signal: controller.signal,
      },
    )
      .then(
        (response) =>
          response.json() as Promise<{
            items?: Array<{ structureId: number; name: string }>;
          }>,
      )
      .then((data) => {
        const npcStructures = (data.items ?? []).map((item) => ({
          id: String(item.structureId),
          name: item.name,
        }));
        setStructures([
          ...npcStructures,
          ...localStructures.filter((local) => !npcStructures.some((npc) => npc.id === local.id)),
        ]);
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setStructures(localStructures);
        }
      });
    return () => {
      controller.abort();
    };
  }, [knownStructures, language, system.id]);

  useEffect(() => {
    if (!isOpen || systemName.trim().length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        fetch(
          `/api/reference/systems?query=${encodeURIComponent(systemName)}&language=${language}`,
          {
            signal: controller.signal,
          },
        )
          .then(
            (response) =>
              response.json() as Promise<{
                items?: Array<{ systemId: number; name: string }>;
              }>,
          )
          .then((data) => {
            setSuggestions(
              (data.items ?? []).map((entry) => ({ id: entry.systemId, name: entry.name })),
            );
          })
          .catch((error: unknown) => {
            if (!(error instanceof DOMException && error.name === "AbortError")) setSuggestions([]);
          });
      },
      180,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, language, systemName]);

  function chooseSystem(nextSystem: SystemOption) {
    setSystem(nextSystem);
    setSystemName(nextSystem.name);
    setStructureId("system");
    setIsOpen(false);
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const structure = structures.find((entry) => entry.id === structureId) ?? null;
    const location = emptyLocation(system, structure);
    if (existingLocations.some((current) => locationKey(current) === locationKey(location))) return;
    onAdd(location);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className={styles.importModal} render={<form onSubmit={submit} />}>
        <DialogHeader>
          <DialogTitle>Add location</DialogTitle>
          <DialogDescription>
            Add a new asset location to track items. You can select a system and optionally a
            specific structure.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="asset-system-search">System</Label>
              <div ref={systemAnchor}>
                <Combobox
                  open={isOpen && systemName.trim().length >= 2}
                  inputValue={systemName}
                  onOpenChange={setIsOpen}
                  onInputValueChange={(value, eventDetails) => {
                    if (eventDetails.reason !== "input-change") return;
                    setSystemName(value);
                    setIsOpen(true);
                  }}
                  onValueChange={(value) => {
                    const match = suggestions.find((entry) => String(entry.id) === String(value));
                    if (match) chooseSystem(match);
                  }}
                >
                  <ComboboxInput
                    id="asset-system-search"
                    showTrigger={false}
                    onFocus={() => {
                      if (suggestions.length > 0) setIsOpen(true);
                    }}
                    placeholder="Type a system name"
                    aria-label="Search systems"
                  />
                  <ComboboxContent anchor={systemAnchor}>
                    <ComboboxList>
                      {suggestions.length > 0 ? (
                        uniqueById(suggestions).map((entry) => (
                          <ComboboxItem key={entry.id} value={String(entry.id)}>
                            <span>{entry.name}</span>
                            <small>System ID {entry.id}</small>
                          </ComboboxItem>
                        ))
                      ) : (
                        <ComboboxEmpty>No matching systems.</ComboboxEmpty>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <Label>Structure</Label>
              <Select
                value={structureId}
                onValueChange={(value) => {
                  if (value) setStructureId(value);
                }}
                items={[
                  { value: "system", label: "System assets (no specific structure)" },
                  ...uniqueById(structures).map((entry) => ({
                    value: entry.id,
                    label: entry.name,
                  })),
                ]}
              >
                <SelectTrigger aria-label="Asset structure">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="system">System assets (no specific structure)</SelectItem>
                    {uniqueById(structures).map((entry) => (
                      <SelectItem key={entry.id} value={entry.id}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <NoPrefetchLink className={styles.dialogLink} href="/structures">
              Add or manage structures
            </NoPrefetchLink>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={isReadOnly}>
            Add location
            <ArrowRight data-icon="inline-end" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const stockCategories = [
  { id: "bpc" as const, label: "Blueprints", icon: FileBox },
  { id: "reactionformula" as const, label: "Reaction formulas", icon: Atom },
  { id: "item" as const, label: "Items", icon: Package },
];

function StockLocationCard({
  location,
  locationId,
  items,
  isVolumesLoading,
  isReadOnly,
  canRemoveLocation,
  isIncluded,
  onView,
  onPaste,
  onClearItems,
  onRemove,
  onIncludeChange,
}: {
  location: StockRecord;
  locationId: number;
  items: StockItem[];
  isVolumesLoading: boolean;
  isReadOnly: boolean;
  canRemoveLocation: boolean;
  isIncluded: boolean;
  onView: (location: StockRecord, filter?: StockFilter) => void;
  onPaste: () => void;
  onClearItems: () => void;
  onRemove: () => void;
  onIncludeChange: (included: boolean) => void;
}) {
  const assemblyLineGroups = AssemblyLineGroups
    .groupBy(
      items,
      (item) =>
        item.assemblyLineGroup === "Blueprints" || item.assemblyLineGroup === "Reaction Formulas"
          ? undefined
          : item.assemblyLineGroup,
    )
    .map((group) => group.assemblyLineGroup);
  const marketOrderCount = items.filter((item) => item.source === "marketOrder").length;
  const installedJobCount = new Set(
    items.map((item) => item.jobId).filter((jobId): jobId is number => jobId !== undefined),
  ).size;
  const stockMetrics = [
    ...stockCategories.map((category) => {
      const categoryItems = items.filter((item) =>
        category.id === "bpc"
          ? isBlueprintStockItem(item)
          : (item.category ?? "item") === category.id,
      );
      return {
        ...category,
        count: new Set(categoryItems.map((item) => item.typeId)).size,
        detail: isVolumesLoading
          ? "Calculating..."
          : formatVolume(categoryItems.reduce((total, item) => total + stockItemVolume(item), 0)),
        filter: { kind: "category" as const, value: category.id },
      };
    }),
    {
      id: "market",
      label: "Market",
      icon: ChartLine,
      count: marketOrderCount,
      detail: "Orders",
      filter: { kind: "orders" as const },
    },
    {
      id: "jobs",
      label: "Jobs",
      icon: Factory,
      count: installedJobCount,
      detail: "Installed jobs",
      filter: { kind: "jobs" as const },
    },
  ].filter((metric) => metric.count > 0);
  return (
    <article className={styles.stockCard}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="max-w-full min-w-0">
          <p className={styles.panelKicker}>{location.systemName}</p>
          <h3 className="wrap-break-word">{location.structureName}</h3>
        </div>
        <div className="ml-auto flex items-center gap-2 font-mono text-xs whitespace-nowrap text-foreground">
          <Label htmlFor={`include-location-${locationId}`}>Include Location</Label>
          <Switch
            id={`include-location-${locationId}`}
            aria-label={`Include ${location.structureName}`}
            checked={isIncluded}
            onCheckedChange={onIncludeChange}
          />
        </div>
        {location.source !== "esi" && location.source !== "marketOrder" && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isReadOnly}
              aria-label={`Paste items at ${location.structureName}`}
              title="Paste items"
              onClick={onPaste}
            >
              <Clipboard data-icon="inline-start" />
              <span>Paste</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isReadOnly || location.items.length === 0}
              aria-label={`Clear all items at ${location.structureName}`}
              title="Clear items and keep this location"
              onClick={onClearItems}
            >
              <ListX data-icon="inline-start" />
              <span>Clear items</span>
            </Button>
            {canRemoveLocation && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isReadOnly}
                aria-label={`Remove location ${location.structureName}`}
                title="Remove this location and its manual items"
                onClick={onRemove}
              >
                <MapPinOff data-icon="inline-start" />
                <span>Remove location</span>
              </Button>
            )}
          </div>
        )}
      </div>
      <div className={styles.stockCardTotals}>
        {stockMetrics.length === 0 ? (
          <Empty className={styles.stockMetricsEmpty}>
            <EmptyDescription>No asset metrics available</EmptyDescription>
          </Empty>
        ) : (
          <ItemGroup className="min-w-0 flex-row flex-wrap justify-start gap-3">
            {stockMetrics.map((metric) => (
              <Item
                aria-label={`View ${metric.label.toLowerCase()}`}
                className="w-fit max-w-28 min-w-0 flex-[0_1_auto] hover:bg-muted"
                key={metric.id}
                onClick={() => {
                  onView(location, metric.filter);
                }}
                render={<button type="button" />}
                size="sm"
                variant="outline"
              >
                <ItemContent className="w-fit min-w-0 flex-[0_1_auto] items-end text-right">
                  <ItemTitle className="w-fit max-w-full min-w-0 justify-start gap-1 overflow-visible text-left wrap-break-word whitespace-normal text-muted-foreground">
                    <metric.icon className="shrink-0" aria-hidden="true" />
                    <span className="w-min">{metric.label}</span>
                  </ItemTitle>
                  <ItemDescription className="flex min-w-0 flex-col items-end gap-0.5 text-right">
                    <strong className="text-base text-foreground">
                      {metric.count.toLocaleString()}
                    </strong>
                    <small className="text-muted-foreground">{metric.detail}</small>
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        )}
      </div>
      <div className={styles.stockMarketCategories}>
        {assemblyLineGroups.length === 0 ? (
          <span>No market categories</span>
        ) : (
          assemblyLineGroups.map((category) => (
            <button
              type="button"
              key={category}
              onClick={() => {
                onView(location, { kind: "market", value: category });
              }}
            >
              {category}
            </button>
          ))
        )}
      </div>
      <button
        type="button"
        className={styles.stockCardViewAll}
        onClick={() => {
          onView(location);
        }}
      >
        <span>View all items</span>
        <b>→</b>
      </button>
    </article>
  );
}

type StockTypeBucket = {
  item: StockItem;
  stockQuantity: number;
  productionQuantity: number;
  sellingQuantity: number;
  buyingQuantity: number;
  bpoCount: number;
  bpoInUseCount: number;
  bpcProductionCount: number;
  bpcProductionRuns: number;
  bpcAvailableCount: number;
  bpcAvailableRuns: number;
  bpcInUseCount: number;
  bpcInUseRuns: number;
  category: StockItem["category"];
  assemblyLineGroup?: string;
};

function ViewItemsModal({
  location,
  locationId,
  jobs,
  filter,
  assetTypeFilter,
  onFilterChange,
  onClearAssetTypeFilter,
  onCancel,
}: {
  location: StockRecord;
  locationId: number;
  jobs: ClientJobsResponse | null;
  filter: StockFilter;
  assetTypeFilter: AssetTypeFilter | null;
  onFilterChange: (filter: StockFilter) => void;
  onClearAssetTypeFilter: () => void;
  onCancel: () => void;
}) {
  const jobTypeIds = new Set(
    location.items
      .filter((item) => item.inBuild === true || item.jobId !== undefined)
      .map((item) => item.typeId),
  );
  const filteredItems = location.items.filter((item) => {
    if (assetTypeFilter !== null && item.typeId !== assetTypeFilter.id) return false;
    if (filter.kind === "all") return true;
    if (filter.kind === "orders") return item.source === "marketOrder";
    if (filter.kind === "jobs") return jobTypeIds.has(item.typeId);
    if (filter.kind === "market") return item.assemblyLineGroup === filter.value;
    return filter.value === "bpc"
      ? isBlueprintStockItem(item)
      : (item.category ?? "item") === filter.value;
  });
  const filteredTypeIds = new Set(filteredItems.map((item) => item.typeId));
  const displayItems = new Map<number, StockTypeBucket>();
  for (const item of location.items) {
    if (!filteredTypeIds.has(item.typeId)) continue;
    const existing = displayItems.get(item.typeId);
    const isMarketOrder = item.source === "marketOrder";
    const isProduction = isActiveProductionItem(item);
    const stockQuantity = !isMarketOrder && !isProduction ? item.quantity : 0;
    const productionQuantity = isProduction ? (item.inBuildQuantity ?? item.quantity) : 0;
    const sellingQuantity = isMarketOrder && item.marketOrderSide !== "buy" ? item.quantity : 0;
    const buyingQuantity = isMarketOrder && item.marketOrderSide === "buy" ? item.quantity : 0;
    const isBlueprint = isBlueprintStockItem(item);
    const isBpo = isBlueprint && item.blueprintType === "bpo";
    const isBpc = isBlueprint && item.blueprintType !== "bpo";
    const bpcRuns =
      item.blueprintPrints?.reduce((total, print) => total + Math.max(0, print.runs), 0) ?? 0;
    const blueprintSummary = {
      bpoCount: isBpo ? item.quantity : 0,
      bpoInUseCount: isBpo && item.inUse ? item.quantity : 0,
      bpcProductionCount: isBpc && item.inBuild ? item.quantity : 0,
      bpcProductionRuns:
        isBpc && item.inBuild
          ? (item.inBuildQuantity ?? item.quantity) * (item.licensedRuns ?? 0)
          : 0,
      bpcAvailableCount: isBpc && !item.inBuild && !item.inUse ? item.quantity : 0,
      bpcAvailableRuns: isBpc && !item.inBuild && !item.inUse ? bpcRuns : 0,
      bpcInUseCount: isBpc && !item.inBuild && item.inUse ? item.quantity : 0,
      bpcInUseRuns: isBpc && !item.inBuild && item.inUse ? bpcRuns : 0,
    };
    if (!existing) {
      displayItems.set(
        item.typeId,
        {
          item,
          stockQuantity,
          productionQuantity,
          sellingQuantity,
          buyingQuantity,
          ...blueprintSummary,
          category: item.category,
          assemblyLineGroup: item.assemblyLineGroup,
        },
      );
      continue;
    }
    existing.stockQuantity += stockQuantity;
    existing.productionQuantity += productionQuantity;
    existing.sellingQuantity += sellingQuantity;
    existing.buyingQuantity += buyingQuantity;
    existing.bpoCount += blueprintSummary.bpoCount;
    existing.bpoInUseCount += blueprintSummary.bpoInUseCount;
    existing.bpcProductionCount += blueprintSummary.bpcProductionCount;
    existing.bpcProductionRuns += blueprintSummary.bpcProductionRuns;
    existing.bpcAvailableCount += blueprintSummary.bpcAvailableCount;
    existing.bpcAvailableRuns += blueprintSummary.bpcAvailableRuns;
    existing.bpcInUseCount += blueprintSummary.bpcInUseCount;
    existing.bpcInUseRuns += blueprintSummary.bpcInUseRuns;
    if (isProduction && !existing.item.inBuild) existing.item = item;
  }
  const buckets = [...displayItems.values()];
  const title =
    filter.kind === "all"
      ? "All items"
      : filter.kind === "orders"
        ? "Orders"
        : filter.kind === "jobs"
          ? "Jobs"
          : filter.kind === "market"
            ? filter.value
            : stockCategories.find((category) => category.id === filter.value)?.label;
  return (
    <ResponsiveDialogDrawer
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={location.structureName}
      description={`${location.systemName} · ${title} · ${buckets.length} item types`}
      headerContent={
        assetTypeFilter && (
          <Button type="button" variant="outline" size="sm" onClick={onClearAssetTypeFilter}>
            <X data-icon="inline-start" />
            {`Remove filter for '${assetTypeFilter.name}'`}
          </Button>
        )
      }
    >
      <div className={styles.stockViewFilters}>
        <button
          type="button"
          className={filter.kind === "all" ? styles.stockFilterActive : ""}
          onClick={() => {
            onFilterChange({ kind: "all" });
          }}
        >
          All
        </button>
        <button
          type="button"
          className={filter.kind === "orders" ? styles.stockFilterActive : ""}
          onClick={() => {
            onFilterChange({ kind: "orders" });
          }}
        >
          Orders
        </button>
        <button
          type="button"
          className={filter.kind === "jobs" ? styles.stockFilterActive : ""}
          onClick={() => {
            onFilterChange({ kind: "jobs" });
          }}
        >
          Jobs
        </button>
        {stockCategories.map((category) => (
          <button
            type="button"
            className={
              filter.kind === "category" && filter.value === category.id
                ? styles.stockFilterActive
                : ""
            }
            key={category.id}
            onClick={() => {
              onFilterChange({ kind: "category", value: category.id });
            }}
          >
            {category.label}
          </button>
        ))}
      </div>
      {buckets.length === 0 ? (
        <Empty className={styles.emptyBuildList}>
          <EmptyDescription>No items recorded at this location.</EmptyDescription>
        </Empty>
      ) : (
        <div className={styles.stockList}>
          {buckets.map(
            (
              {
                item,
                stockQuantity,
                productionQuantity,
                sellingQuantity,
                buyingQuantity,
                bpoCount,
                bpoInUseCount,
                bpcProductionCount,
                bpcProductionRuns,
                bpcAvailableCount,
                bpcAvailableRuns,
                bpcInUseCount,
                bpcInUseRuns,
              },
              itemIndex,
            ) => {
              const categoryLabel = item.assemblyLineGroup ?? item.category ?? "Item";
              const showCategory =
                filter.kind === "all" || (filter.kind === "category" && filter.value === "item");
              const isBlueprint = isBlueprintStockItem(item);
              const isReaction = item.category === "reactionformula";
              const nextProductionJobMinutes = getIndustryJobMinutesUntil(
                getNextIndustryJobEndTime(item.typeId, jobs, locationId),
              );
              const productionLabel = `${productionQuantity.toLocaleString()} in production${nextIndustryJobDetail(nextProductionJobMinutes)}`;
              return (
                <div className={styles.stockRow} key={`${item.typeId}:${itemIndex}`}>
                  <div className={styles.stockIdentityStack}>
                    <TypeIdentity
                      name={item.name}
                      subline={showCategory ? categoryLabel : undefined}
                      typeId={item.typeId}
                      imageSize={40}
                      className={styles.stockTypeIdentity}
                      variation={item.category === "reactionformula" ? "bpc" : "icon"}
                      linkPath={null}
                      blueprintType={
                        isBlueprintStockItem(item) ? (bpoCount > 0 ? "bpo" : "bpc") : undefined
                      }
                    />
                  </div>
                  {isBlueprint ? (
                    <div className={styles.stockAggregateList}>
                      {bpoCount > 0 && (
                        <span>
                          <FileBox aria-hidden="true" />
                          <b>{`${bpoInUseCount.toLocaleString()} / ${bpoCount.toLocaleString()}`}</b>
                          <small>BPO in use</small>
                        </span>
                      )}
                      {bpcProductionCount > 0 && (
                        <span>
                          <Files aria-hidden="true" />
                          <b>
                            {`${bpcProductionRuns.toLocaleString()} Runs on ${bpcProductionCount.toLocaleString()} BPC`}
                          </b>
                          <small>In production</small>
                        </span>
                      )}
                      {bpcInUseCount > 0 && (
                        <span>
                          <Files aria-hidden="true" />
                          <b>
                            {`${bpcInUseRuns.toLocaleString()} runs on ${bpcInUseCount.toLocaleString()}`}
                          </b>
                          <small>BPC Busy</small>
                        </span>
                      )}
                      <span>
                        <Package aria-hidden="true" />
                        <b>
                          {bpcAvailableCount === 0
                            ? "0"
                            : `${bpcAvailableRuns.toLocaleString()} runs on ${bpcAvailableCount.toLocaleString()}`}
                        </b>
                        <small>BPC Available</small>
                      </span>
                    </div>
                  ) : (
                    <div className={styles.stockAggregateList}>
                      {productionQuantity > 0 && (
                        <span>
                          {isReaction ? (
                            <Atom aria-hidden="true" />
                          ) : (
                            <span
                              className={styles.availableSourceIcon}
                              data-source="industry"
                              data-tooltip={productionLabel}
                              aria-label={productionLabel}
                              role="img"
                              tabIndex={0}
                            >
                              <Factory aria-hidden="true" />
                            </span>
                          )}
                          <b>{productionQuantity.toLocaleString()}</b>
                          <small>{isReaction ? "In use" : "In production"}</small>
                        </span>
                      )}
                      <span
                        className={`${styles.stockAggregateStock} ${
                          isReaction ? styles.stockAggregateReactionStock : ""
                        }`}
                      >
                        <Package aria-hidden="true" />
                        <b>{stockQuantity.toLocaleString()}</b>
                        <small>Available</small>
                      </span>
                      <span>
                        <ShoppingCart aria-hidden="true" />
                        <b>{sellingQuantity.toLocaleString()}</b>
                        <small>Selling</small>
                      </span>
                      <span>
                        <ShoppingCart aria-hidden="true" />
                        <b>{buyingQuantity.toLocaleString()}</b>
                        <small>Buying</small>
                      </span>
                    </div>
                  )}
                </div>
              );
            },
          )}
        </div>
      )}
    </ResponsiveDialogDrawer>
  );
}

function StockPasteModal({
  location,
  language,
  isReadOnly,
  onCancel,
  onPending,
  onImport,
}: {
  location: StockRecord;
  language: SdeLanguage;
  isReadOnly: boolean;
  onCancel: () => void;
  onPending: (operation: Promise<void>) => void;
  onImport: (items: StockItem[]) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"replace" | "add">("add");
  const [results, setResults] = useState<PasteResult[]>([]);
  const [isResolving, setIsResolving] = useState(false);
  const [error, setError] = useState("");

  async function resolveItems(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const match = line.match(/^(.*?)\s+(\d+)$/);
        return match ? { name: match[1].trim(), quantity: Number(match[2]) } : { name: line };
      });
    if (parsed.length === 0) {
      setError("Paste at least one item and quantity.");
      return;
    }
    setIsResolving(true);
    setError("");
    try {
      const response = await fetch(
        "/api/reference/types",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ language, items: parsed }),
        },
      );
      const data = (await response.json()) as { items?: PasteResult[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Could not resolve the pasted assets.");
      const resolved = data.items ?? [];
      setResults(resolved);
      const importable = resolved.filter(
        (item): item is PasteResult & { typeId: number; quantity: number } =>
          item.error === undefined && item.typeId !== undefined && item.quantity !== undefined,
      );
      if (resolved.length > 0 && importable.length === resolved.length) {
        const imported = importable.map((item) => ({
          typeId: item.typeId,
          name: item.name,
          quantity: item.quantity,
          assembledVolume: item.assembledVolume ?? 0,
          packagedVolume: item.packagedVolume,
          category: item.category ?? "item",
          assemblyLineGroup: item.assemblyLineGroup,
        }));
        const normalized = mergeItems([], imported);
        await onImport(mode === "replace" ? normalized : mergeItems(location.items, normalized));
      }
    }
    catch (resolveError) {
      setResults([]);
      setError(
        resolveError instanceof Error
          ? resolveError.message
          : "Could not resolve the pasted assets.",
      );
    }
    finally {
      setIsResolving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        className={styles.importModal}
        render={
          <form
            onSubmit={(event) => {
              const operation = resolveItems(event);
              onPending(operation);
              void operation;
            }}
          />
        }
      >
        <DialogHeader>
          <DialogTitle>Paste items</DialogTitle>
          <DialogDescription>
            Paste the items you want to add or replace in your assets. One item per line. Put the
            quantity at the end of each line.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <RadioGroup
            className={styles.stockMode}
            value={mode}
            onValueChange={(value) => {
              setMode(value as "add" | "replace");
            }}
            aria-label="Paste mode"
          >
            <Label>
              <RadioGroupItem value="add" />
              Add to existing
            </Label>
            <Label>
              <RadioGroupItem value="replace" />
              Replace existing
            </Label>
          </RadioGroup>
          <Textarea
            className={styles.importTextarea}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setResults([]);
              setError("");
            }}
            placeholder={"Tritanium 100000\nPyerite 50000"}
            aria-label="Asset items and quantities"
            autoFocus
          />
          {error && (
            <Alert variant="destructive" className={styles.importError}>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {results.length > 0 && (
            <div className={styles.importResults}>
              {results.map((item, index) => (
                <div
                  className={item.error ? styles.importResultInvalid : styles.importResult}
                  key={`${item.name}-${index}`}
                >
                  <span>
                    {item.name}
                    {item.quantity ? ` × ${item.quantity}` : ""}
                  </span>
                  <small>{item.error ?? `Type ID ${item.typeId}`}</small>
                </div>
              ))}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={isReadOnly || isResolving || text.trim().length === 0}>
            {isResolving ? "Checking list..." : "Save items"}
            <ArrowRight data-icon="inline-end" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function mergeItems(existing: StockItem[], imported: StockItem[]) {
  const items = existing.map((item) => ({ ...item }));
  for (const item of imported) {
    const current = items.find(
      (entry) =>
        entry.typeId === item.typeId
        && entry.isPackaged === item.isPackaged
        && (entry.category ?? "item") === (item.category ?? "item"),
    );
    if (current) {
      current.quantity += item.quantity;
      current.blueprintType ??= item.blueprintType;
      current.me ??= item.me;
      current.te ??= item.te;
      if (item.blueprintPrints) {
        current.blueprintPrints = [...(current.blueprintPrints ?? []), ...item.blueprintPrints];
      }
      current.assembledVolume = item.assembledVolume;
      current.packagedVolume = item.packagedVolume;
    }
    else {
      items.push(item);
    }
  }
  return items;
}

async function hydrateVolumes(records: StockRecord[], language: SdeLanguage) {
  const typeIdsNeedingMetadata = records.flatMap((record) =>
    record.items
      .filter(
        (item) =>
          item.assembledVolume === undefined
          || (item.isPackaged === true && item.packagedVolume === undefined)
          || item.techLevel === undefined
          || item.category === undefined
          || item.assemblyLineGroup === undefined,
      )
      .map((item) => item.typeId),
  );
  if (typeIdsNeedingMetadata.length === 0) return records;
  let metadata: Awaited<ReturnType<typeof fetchTypeMetadata>> = [];
  try {
    metadata = await fetchTypeMetadata(typeIdsNeedingMetadata, language);
  }
  catch {
    return records;
  }
  const metadataByTypeId = new Map(metadata.map((item) => [item.typeId, item]));
  const hydrated = records.map((record) => {
    const items = record.items.map((item) => {
      const itemMetadata = metadataByTypeId.get(item.typeId);
      return itemMetadata
        ? {
            ...item,
            assembledVolume: itemMetadata.assembledVolume ?? 0,
            packagedVolume: itemMetadata.packagedVolume,
            techLevel: itemMetadata.techLevel,
            category: itemMetadata.category ?? item.category ?? "item",
            assemblyLineGroup: itemMetadata.assemblyLineGroup,
          }
        : item;
    });
    return items.every((item, index) => item === record.items[index])
      ? record
      : { ...record, items };
  });
  return hydrated;
}
