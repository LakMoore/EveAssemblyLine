"use client";

import { useEffect, useRef, useState } from "react";
import { Clipboard, Copy, ListRestart, Save, Trash2, WandSparkles, X } from "lucide-react";
import type {
  ClientPlanStockpile,
  ClientStockpileItem,
  PlanStockpileLocations,
} from "@/lib/planning/types";
import type { ProductionActivity, ProductionGroupKey } from "@/lib/planning/productionGroups";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DrawerFooter } from "@/components/ui/drawer";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import TypeIdentity from "@/components/TypeIdentity/TypeIdentity";
import TypeSearch, { type TypeSearchResult } from "@/components/TypeSearch";
import { fetchFitting, searchStockpileFittings } from "@/lib/client/fittings";
import type { SavedFitting } from "@/lib/fittings/model";
import {
  addStockpileFitting,
  expandStockpileItems,
  reconcileStockpilePaste,
} from "@/lib/planning/stockpileFittings";
import { adjustStockpileQuantityRange } from "@/lib/planning/stockpileItems";
import { fetchTypeMetadata } from "@/lib/reference/types";
import { Spinner } from "@/components/ui/spinner";
import PasteListDialog from "@/components/PasteListDialog";
import type { SdeLanguage } from "@/lib/reference/languages";
import { cn } from "@/lib/utils";
import ResponsiveDialogDrawer from "@/components/ResponsiveDialogDrawer";
import { Label } from "./ui/label";

type ActivityLocationOption = {
  locationId: number;
  systemId?: number;
  systemName?: string;
  name: string;
  kind: "station" | "structure";
  disabled?: boolean;
  baseYield: number;
  baseManufacturingMe: number;
};

type StockLocationOption = ActivityLocationOption;

type GroupFacilityOption = ActivityLocationOption & {
  sizeId: number;
  materialPercentage: number;
  timePercentage: number;
};

export type ProductionGroupOption = {
  key: ProductionGroupKey;
  label: string;
  activity: ProductionActivity;
  facilities: GroupFacilityOption[];
};

type LocationBonus = "manufacturing" | "reprocessing" | "none";

function locationBonus(option: ActivityLocationOption, bonus: LocationBonus) {
  if (bonus === "reprocessing") return option.baseYield;
  if (bonus === "manufacturing") return option.baseManufacturingMe;
  return 0;
}

/** Checks whether a stockpile quantity is a positive, exactly representable integer. */
function isPositiveSafeInteger(quantity: number): boolean {
  return Number.isSafeInteger(quantity) && quantity > 0;
}

/** Returns a validation message when the stockpile bounds are invalid. */
function getStockpileRangeError(minQuantity: number, maxQuantity: number): string | undefined {
  if (!isPositiveSafeInteger(minQuantity) || !isPositiveSafeInteger(maxQuantity)) {
    return "Min and Max must be positive whole numbers within the supported range.";
  }
  if (minQuantity > maxQuantity) return "Min must not exceed Max.";
  return undefined;
}

function formatLocationBonus(option: ActivityLocationOption, bonus: LocationBonus) {
  if (bonus === "reprocessing") return `Yield ${option.baseYield.toFixed(1)}%`;
  if (bonus === "manufacturing") return `ME ${option.baseManufacturingMe.toFixed(1)}%`;
  return undefined;
}

function formatSelectedLocationModifier(
  option: ActivityLocationOption | undefined,
  bonus: LocationBonus,
) {
  if (!option || bonus === "none") return undefined;
  const value = locationBonus(option, bonus);
  if (bonus === "reprocessing") {
    return value === 0 ? undefined : `Yield ${value.toFixed(1)}%`;
  }
  return value === 0 ? undefined : `ME ${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function LocationCombobox({
  label,
  options,
  selected,
  bonus,
  onSelect,
}: {
  label: string;
  options: ActivityLocationOption[];
  selected: ActivityLocationOption | undefined;
  bonus: LocationBonus;
  onSelect: (locationId: number) => void;
}) {
  const anchor = useComboboxAnchor();
  const [query, setQuery] = useState(selected?.name ?? "");
  const [isOpen, setIsOpen] = useState(false);
  const filteredOptions = options
    .filter((location) =>
      location.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    )
    .sort(
      (left, right) =>
        (bonus === "reprocessing"
          ? right.baseYield - left.baseYield
          : locationBonus(left, bonus) - locationBonus(right, bonus))
        || left.name.localeCompare(right.name),
    );
  const groupedOptions = [
    { kind: "structure" as const, label: "Structures" },
    { kind: "station" as const, label: "Stations" },
  ]
    .map((group) => ({
      ...group,
      options: filteredOptions.filter((location) => location.kind === group.kind).slice(0, 50),
    }))
    .filter((group) => group.options.length > 0);

  return (
    <div ref={anchor} className="w-full">
      <Combobox
        items={groupedOptions.flatMap((group) => group.options)}
        filter={null}
        value={selected ?? null}
        isItemEqualToValue={(item, value) => item.locationId === value.locationId}
        open={isOpen}
        itemToStringLabel={(location: ActivityLocationOption) => location.name}
        inputValue={isOpen ? query : (selected?.name ?? "")}
        onOpenChange={setIsOpen}
        onInputValueChange={(value, eventDetails) => {
          if (eventDetails.reason !== "input-change") {
            setQuery(selected?.name ?? "");
            return;
          }
          setQuery(value);
          setIsOpen(true);
        }}
        onValueChange={(location) => {
          if (!location) return;
          setQuery(location.name);
          setIsOpen(false);
          onSelect(location.locationId);
        }}
      >
        <ComboboxInput
          className="w-full"
          placeholder={`Search ${label.toLocaleLowerCase()}`}
          aria-label={label}
          onFocus={() => {
            setQuery("");
            setIsOpen(true);
          }}
        />
        <ComboboxContent anchor={anchor}>
          <ComboboxEmpty>No matching locations.</ComboboxEmpty>
          <ComboboxList>
            {groupedOptions.map((group) => (
              <ComboboxGroup key={group.kind}>
                <ComboboxLabel>{group.label}</ComboboxLabel>
                {group.options.map((location) => (
                  <ComboboxItem
                    key={location.locationId}
                    value={location}
                    disabled={location.disabled}
                  >
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                      <span className="truncate">{location.name}</span>
                      {formatLocationBonus(location, bonus) && (
                        <span className="shrink-0 text-muted-foreground">
                          {formatLocationBonus(location, bonus)}
                        </span>
                      )}
                    </span>
                  </ComboboxItem>
                ))}
              </ComboboxGroup>
            ))}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}

type PlannerStockpileDialogProps = {
  stockpile: ClientPlanStockpile | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (stockpile: ClientPlanStockpile) => boolean | undefined;
};

type PlannerStockpileDetailsDialogProps = PlannerStockpileDialogProps & {
  activityLocations: ActivityLocationOption[];
  stockLocations: StockLocationOption[];
  locationsLoading?: boolean;
  locationsError?: string | null;
  productionGroups: ProductionGroupOption[];
  onAutoAssign: (stockpile: ClientPlanStockpile) => Partial<Record<ProductionGroupKey, number>>;
};

type PlannerStockpileItemsDialogProps = PlannerStockpileDialogProps & {
  language: SdeLanguage;
};

const activityLocationFields: Array<{
  key: keyof Omit<PlanStockpileLocations, "stock">;
  label: string;
  bonus: LocationBonus;
}> = [
  { key: "manufacturing", label: "Manufacturing location", bonus: "manufacturing" },
  { key: "reactions", label: "Reaction location", bonus: "none" },
  { key: "reprocessing", label: "Reprocessing location", bonus: "reprocessing" },
  { key: "copying", label: "Copying location", bonus: "manufacturing" },
  { key: "invention", label: "Invention location", bonus: "manufacturing" },
];

function addItems(
  current: ClientStockpileItem[],
  importedItems: Array<{
    name: string;
    typeId: number;
    quantity?: number;
    minQuantity?: number;
    maxQuantity?: number;
    category?: string;
  }>,
): ClientStockpileItem[] {
  const next = current.map((item) => ({ ...item }));
  for (const imported of importedItems) {
    const minQuantity = imported.minQuantity ?? imported.quantity ?? 1;
    const maxQuantity = imported.maxQuantity ?? imported.quantity ?? minQuantity;
    const existingIndex = next.findIndex(
      (item) => !item.fitting && item.typeId === imported.typeId && !item.fromCompression,
    );
    const item =
      existingIndex >= 0
        ? {
            ...next[existingIndex],
            minQuantity: next[existingIndex].minQuantity + minQuantity,
            maxQuantity: next[existingIndex].maxQuantity + maxQuantity,
          }
        : {
            name: imported.name,
            categoryName: imported.category ?? "Unknown",
            typeId: imported.typeId,
            minQuantity,
            maxQuantity,
            me: 0,
            te: 0,
            fromCompression: false,
            isIncluded: true,
          };
    next.splice(existingIndex >= 0 ? existingIndex : next.length, 1);
    next.unshift(item);
  }
  return next;
}

function useStockpileDraft(stockpile: ClientPlanStockpile | null) {
  const [draft, setDraft] = useState<ClientPlanStockpile | null>(() => stockpile);

  return [draft, setDraft] as const;
}

function StockpileDetailsContent({
  draft,
  activityLocations,
  stockLocations,
  productionGroups,
  error,
  locationsLoading,
  locationsError,
  onChange,
}: {
  draft: ClientPlanStockpile;
  activityLocations: ActivityLocationOption[];
  stockLocations: StockLocationOption[];
  productionGroups: ProductionGroupOption[];
  error: string;
  locationsLoading: boolean;
  locationsError: string | null;
  onChange: (stockpile: ClientPlanStockpile) => void;
}) {
  function selectStockLocation(locationId: number) {
    const location = stockLocations.find((candidate) => candidate.locationId === locationId);
    onChange({
      ...draft,
      stockLocationName: location?.name ?? draft.stockLocationName,
      locations: { ...draft.locations, stock: locationId },
    });
  }

  function selectGroupFacility(key: ProductionGroupKey, value: string | null) {
    const currentAssignments = draft.groupAssignments ?? {};
    const { [key]: _previousAssignment, ...remainingAssignments } = currentAssignments;
    const assignments =
      !value || value === "default"
        ? remainingAssignments
        : { ...currentAssignments, [key]: Number(value) };
    onChange({
      ...draft,
      groupAssignments: Object.keys(assignments).length > 0 ? assignments : undefined,
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {locationsLoading && <Spinner aria-label="Loading locations" />}
      {locationsError && (
        <Alert variant="destructive">
          <AlertDescription>{locationsError}</AlertDescription>
        </Alert>
      )}
      {!locationsLoading && !locationsError && stockLocations.length === 0 && (
        <Alert>
          <AlertDescription>
            No SDE stations or saved structures are available.{" "}
            <a className="underline" href="/structures">
              Configure a structure
            </a>
            .
          </AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Label className="flex min-w-0 flex-col gap-2">
          <span className="text-xs font-medium uppercase">Stockpile name</span>
          <Input
            value={draft.name}
            onChange={(event) => {
              onChange({ ...draft, name: event.target.value });
            }}
            placeholder="e.g. Jita staging"
            aria-label="Stockpile name"
          />
        </Label>
        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-xs font-medium uppercase">
            Stockpile location (end destination)
          </span>
          <LocationCombobox
            label="Stockpile location (end destination)"
            options={stockLocations}
            selected={stockLocations.find(
              (location) => location.locationId === draft.locations.stock,
            )}
            bonus="none"
            onSelect={selectStockLocation}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {activityLocationFields.map(({ key, label, bonus }) => {
          const selected = activityLocations.find(
            (location) => location.locationId === draft.locations[key],
          );
          return (
            <Label className="flex min-w-0 flex-col gap-2" key={key}>
              <span className="flex items-center justify-between gap-2 text-xs font-medium uppercase">
                <span>{label}</span>
                {formatSelectedLocationModifier(selected, bonus) && (
                  <span className="shrink-0 text-muted-foreground">
                    {formatSelectedLocationModifier(selected, bonus)}
                  </span>
                )}
              </span>
              <LocationCombobox
                label={label}
                options={activityLocations}
                selected={selected}
                bonus={bonus}
                onSelect={(locationId) => {
                  onChange({
                    ...draft,
                    locations: { ...draft.locations, [key]: locationId },
                  });
                }}
              />
            </Label>
          );
        })}
      </div>

      {productionGroups.length > 0 && (
        <section className="flex min-w-0 flex-col gap-3 border-t pt-4">
          <div>
            <h3 className="text-sm font-medium">Production facilities</h3>
            <p className="text-xs text-muted-foreground">
              Optionally, assign specialized facilities by product group, or use the activity
              default. The buttons in the footer are a great place to start.
            </p>
          </div>
          <div className="grid min-w-0 gap-x-3 gap-y-8 sm:grid-cols-2">
            {productionGroups.map((group) => {
              const selectedId = draft.groupAssignments?.[group.key];
              const defaultFacility = activityLocations.find(
                (facility) =>
                  facility.locationId
                  === draft.locations[
                    group.activity === "manufacturing" ? "manufacturing" : "reactions"
                  ],
              );
              const materialPercentage =
                group.facilities.find(
                  (facility) => facility.locationId === (selectedId ?? defaultFacility?.locationId),
                )?.materialPercentage ?? 0;
              const groupLocations = new Map(
                activityLocations
                  .filter((location) => location.kind === "station")
                  .map((location) => [location.locationId, location]),
              );
              for (const facility of group.facilities) {
                groupLocations.set(
                  facility.locationId,
                  {
                    ...facility,
                    baseManufacturingMe: facility.materialPercentage,
                  },
                );
              }
              return (
                <div className="flex min-w-0 flex-col gap-2" key={group.key}>
                  <span className="flex items-center justify-between gap-2 text-xs font-medium uppercase">
                    <span>{group.label}</span>
                    <span className="shrink-0 text-muted-foreground">
                      ME {materialPercentage > 0 ? "+" : ""}
                      {materialPercentage.toFixed(1)}%
                    </span>
                  </span>
                  <div className="flex min-w-0 items-center gap-2">
                    <LocationCombobox
                      label={`${group.label} facility`}
                      options={[...groupLocations.values()]}
                      selected={groupLocations.get(selectedId ?? defaultFacility?.locationId ?? 0)}
                      bonus="manufacturing"
                      onSelect={(locationId) => {
                        selectGroupFacility(group.key, String(locationId));
                      }}
                    />
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Use ${group.activity === "reaction" ? "reaction" : "manufacturing"} default for ${group.label}`}
                            disabled={selectedId === undefined}
                            onClick={() => {
                              selectGroupFacility(group.key, null);
                            }}
                          />
                        }
                      >
                        <ListRestart />
                      </TooltipTrigger>
                      <TooltipContent>Use activity default</TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function StockpileItemsContent({
  draft,
  language,
  error,
  onError,
  onChange,
  onAddFitting,
  pending,
  onPendingChange,
}: {
  draft: ClientPlanStockpile;
  language: SdeLanguage;
  error: string;
  onError: (message: string) => void;
  onChange: (stockpile: ClientPlanStockpile) => void;
  onAddFitting: (fitting: SavedFitting) => void;
  pending: boolean;
  onPendingChange: (pending: boolean) => void;
}) {
  const [isPasteOpen, setIsPasteOpen] = useState(false);
  const [editingQuantityIndex, setEditingQuantityIndex] = useState<number | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  function updateItems(items: ClientStockpileItem[]) {
    onChange({ ...draft, items });
  }

  async function copyList() {
    try {
      if (!draft.items.some((item) => item.fitting)) {
        await navigator.clipboard.writeText(
          draft.items
            .map((item) =>
              item.minQuantity === item.maxQuantity
                ? `${item.name}\t${item.minQuantity}`
                : `${item.name}\t${item.minQuantity}-${item.maxQuantity}`,
            )
            .join("\n"),
        );
        return;
      }
      const expanded = expandStockpileItems(
        draft.items.map((item) => ({ ...item, isIncluded: true })),
      );
      const metadata = await fetchTypeMetadata(
        expanded.map((item) => item.typeId),
        language,
      );
      const names = new Map(metadata.map((item) => [item.typeId, item.name]));
      await navigator.clipboard.writeText(
        expanded
          .map(
            (item) =>
              `${names.get(item.typeId) ?? draft.items.find((entry) => !entry.fitting && entry.typeId === item.typeId)?.name ?? `Type ${item.typeId}`}\t${item.minQuantity === item.maxQuantity ? item.minQuantity : `${item.minQuantity}-${item.maxQuantity}`}`,
          )
          .join("\n"),
      );
    }
    catch {
      onError("Could not copy this build list.");
    }
  }

  function removeCompressionItems() {
    updateItems(draft.items.filter((item) => !item.fromCompression));
  }

  async function submitTypeSearch(item: TypeSearchResult): Promise<void> {
    if (!item.fittingSource) {
      updateItems(addItems(draft.items, [item]));
      return;
    }
    onError("");
    onPendingChange(true);
    try {
      const result = await fetchFitting(
        item.fittingSource.scope,
        item.fittingSource.collectionId,
        item.fittingSource.id,
      );
      if (result.stale) {
        throw new Error("Could not verify this fitting. Retry when the server is available.");
      }
      if (active.current) onAddFitting(result.fitting);
    }
    catch (failure) {
      if (active.current) {
        onError(failure instanceof Error ? failure.message : "Could not add this fitting.");
      }
    }
    finally {
      if (active.current) onPendingChange(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <section className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-auto min-w-0">
            <h3 className="text-sm font-medium">What you want to stock</h3>
            <p className="text-xs text-muted-foreground">
              Refill below Min in whole stock units; the difference between Min and Max sets the
              stock unit. If Min exceeds Max, Max is raised to Min; if Max falls below Min, Min is
              lowered to Max.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setIsPasteOpen(true);
            }}
          >
            <Clipboard data-icon="inline-start" aria-hidden="true" />
            Paste list
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void copyList()}
            disabled={draft.items.length === 0}
          >
            <Copy data-icon="inline-start" aria-hidden="true" />
            Copy list
          </Button>
          {draft.items.some((item) => item.fromCompression) && (
            <Button type="button" variant="outline" onClick={removeCompressionItems}>
              Remove compression
            </Button>
          )}
        </div>
        <TypeSearch
          language={language}
          placeholder="Search items by name or type ID"
          ariaLabel="Search stockpile items by name or type ID"
          additionalSearch={searchStockpileFittings}
          disabled={pending}
          onSelect={(item) => void submitTypeSearch(item)}
        />
        {pending && <Spinner aria-label="Loading fitting contents" />}
        {draft.items.length === 0 ? (
          <Empty>
            <EmptyDescription>Search for an item above to start this stockpile.</EmptyDescription>
          </Empty>
        ) : (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="hidden min-w-0 grid-cols-[2.5rem_minmax(0,1fr)_5rem_5rem_2rem] items-center gap-2 text-xs text-muted-foreground sm:grid">
              <span aria-hidden="true" />
              <span aria-hidden="true" />
              <span className="text-right">Min</span>
              <span className="text-right">Max</span>
              <span aria-hidden="true" />
            </div>
            {draft.items.map((item, index) => {
              const rangeError = getStockpileRangeError(item.minQuantity, item.maxQuantity);
              const rangeErrorId = `stockpile-item-range-error-${index}`;
              return (
                <div
                  className={cn(
                    "grid min-w-0 grid-cols-[2.5rem_minmax(0,1fr)_2rem] items-center gap-2 transition-opacity sm:grid-cols-[2.5rem_minmax(0,1fr)_5rem_5rem_2rem]",
                    item.isIncluded === false && "opacity-50",
                  )}
                  key={
                    item.fitting
                      ? `fitting:${item.fitting.id}`
                      : `${item.typeId}-${item.fromCompression}`
                  }
                >
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Switch
                          className="mx-1 shrink-0"
                          aria-label={`Include ${item.name} in plan`}
                          checked={item.isIncluded !== false}
                          onCheckedChange={(isIncluded) => {
                            updateItems(
                              draft.items.map((entry, itemIndex) =>
                                itemIndex === index ? { ...entry, isIncluded } : entry,
                              ),
                            );
                          }}
                        />
                      }
                    />
                    <TooltipContent>Include in stockpile?</TooltipContent>
                  </Tooltip>
                  <TypeIdentity
                    name={item.name}
                    typeId={item.typeId}
                    subline={item.fitting ? "Fitting" : undefined}
                    linkPath={item.fitting ? null : undefined}
                    variation={
                      item.iconCategory === "bpo"
                        ? "bp"
                        : item.iconCategory === "bpc" || item.iconCategory === "reactionformula"
                          ? "bpc"
                          : "icon"
                    }
                    className="min-w-0"
                  />
                  <div className="col-span-2 col-start-2 row-start-2 flex min-w-0 items-center gap-2 sm:contents">
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground sm:block">
                      <span className="shrink-0 sm:sr-only">Min</span>
                      <Input
                        className="min-w-0 flex-1 text-right"
                        type={editingQuantityIndex === index ? "number" : "text"}
                        min="1"
                        step="1"
                        value={
                          editingQuantityIndex === index
                            ? item.minQuantity
                            : item.minQuantity.toLocaleString(language)
                        }
                        aria-label={`${item.name} minimum quantity`}
                        aria-invalid={rangeError !== undefined}
                        aria-describedby={rangeError ? rangeErrorId : undefined}
                        onFocus={() => {
                          setEditingQuantityIndex(index);
                        }}
                        onBlur={() => {
                          setEditingQuantityIndex(null);
                        }}
                        onChange={(event) => {
                          const minQuantity = Math.max(1, Number(event.target.value) || 1);
                          updateItems(
                            draft.items.map((entry, itemIndex) =>
                              itemIndex === index
                                ? {
                                    ...entry,
                                    ...adjustStockpileQuantityRange(
                                      entry,
                                      "minQuantity",
                                      minQuantity,
                                    ),
                                  }
                                : entry,
                            ),
                          );
                        }}
                      />
                    </label>
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground sm:block">
                      <span className="shrink-0 sm:sr-only">Max</span>
                      <Input
                        className="min-w-0 flex-1 text-right"
                        type={editingQuantityIndex === index ? "number" : "text"}
                        min="1"
                        step="1"
                        value={
                          editingQuantityIndex === index
                            ? item.maxQuantity
                            : item.maxQuantity.toLocaleString(language)
                        }
                        aria-label={`${item.name} maximum quantity`}
                        aria-invalid={rangeError !== undefined}
                        aria-describedby={rangeError ? rangeErrorId : undefined}
                        onFocus={() => {
                          setEditingQuantityIndex(index);
                        }}
                        onBlur={() => {
                          setEditingQuantityIndex(null);
                        }}
                        onChange={(event) => {
                          const maxQuantity = Math.max(1, Number(event.target.value) || 1);
                          updateItems(
                            draft.items.map((entry, itemIndex) =>
                              itemIndex === index
                                ? {
                                    ...entry,
                                    ...adjustStockpileQuantityRange(
                                      entry,
                                      "maxQuantity",
                                      maxQuantity,
                                    ),
                                  }
                                : entry,
                            ),
                          );
                        }}
                      />
                    </label>
                  </div>
                  <Button
                    type="button"
                    variant="destructive"
                    size="icon-sm"
                    aria-label={`Remove ${item.name}`}
                    className="col-start-3 row-start-1 sm:col-auto sm:row-auto"
                    onClick={() => {
                      updateItems(draft.items.filter((_, itemIndex) => itemIndex !== index));
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                  {rangeError && (
                    <span id={rangeErrorId} className="sr-only">
                      {rangeError}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {isPasteOpen && (
        <PasteListDialog
          language={language}
          description="Use one item per line. A single quantity sets both bounds; use Type<TAB>Min-Max for a range."
          placeholder={"Raven 2\nVargur 1\nMarshal\t10-12"}
          currentItems={draft.items.filter((item) => !item.fitting)}
          onCancel={() => {
            setIsPasteOpen(false);
          }}
          onImport={(items, mode) => {
            updateItems(reconcileStockpilePaste(draft.items, items, mode));
            setIsPasteOpen(false);
          }}
        />
      )}
    </div>
  );
}

function PlannerStockpileDialogLayout({
  open,
  onOpenChange,
  title,
  description,
  content,
  onAuto,
  onDefaultAll,
  onSave,
  saveDisabled = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  content: React.ReactNode;
  onAuto?: () => void;
  onDefaultAll?: () => void;
  onSave: () => void;
  saveDisabled?: boolean;
}) {
  const [pendingAction, setPendingAction] = useState<"auto" | "defaultAll" | null>(null);

  function confirmAction() {
    if (pendingAction === "auto") onAuto?.();
    if (pendingAction === "defaultAll") onDefaultAll?.();
    setPendingAction(null);
  }

  if (!open) return null;

  const actionButtons = (
    <div className="flex gap-2">
      {onAuto && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setPendingAction("auto");
          }}
        >
          <WandSparkles data-icon="inline-start" aria-hidden="true" />
          Auto Assign
        </Button>
      )}
      {onDefaultAll && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setPendingAction("defaultAll");
          }}
        >
          <ListRestart data-icon="inline-start" aria-hidden="true" />
          Default All
        </Button>
      )}
    </div>
  );

  const standardFooterActions = (
    <div className="flex gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          onOpenChange(false);
        }}
      >
        <X data-icon="inline-start" aria-hidden="true" />
        Cancel
      </Button>
      <Button type="button" disabled={saveDisabled} onClick={onSave}>
        <Save data-icon="inline-start" aria-hidden="true" />
        Save changes
      </Button>
    </div>
  );

  const confirmationDialog = (
    <Dialog
      open={pendingAction !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setPendingAction(null);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Are you sure?</DialogTitle>
          <DialogDescription>
            {pendingAction === "auto"
              ? "Auto assignment will replace the current production facility overrides."
              : "Default All will clear every production facility override and use the activity defaults."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setPendingAction(null);
            }}
          >
            Cancel
          </Button>
          <Button type="button" onClick={confirmAction}>
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return (
    <>
      <ResponsiveDialogDrawer
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={description}
        drawerFooterContent={
          <DrawerFooter className="flex-row flex-wrap justify-between sm:justify-between!">
            {actionButtons}
            {standardFooterActions}
          </DrawerFooter>
        }
        dialogFooterContent={
          <DialogFooter className="flex-row justify-between sm:justify-between!">
            {actionButtons}
            {standardFooterActions}
          </DialogFooter>
        }
      >
        {content}
      </ResponsiveDialogDrawer>
      {confirmationDialog}
    </>
  );
}

export function PlannerStockpileDetailsDialog({
  stockpile,
  open,
  activityLocations,
  stockLocations,
  locationsLoading = false,
  locationsError = null,
  productionGroups,
  onAutoAssign,
  onOpenChange,
  onSave,
}: PlannerStockpileDetailsDialogProps) {
  const [draft, setDraft] = useStockpileDraft(stockpile);
  const [error, setError] = useState("");

  if (!open || !draft) return null;
  const currentDraft = draft;

  /** Saves only stockpiles whose destination and activity locations are explicitly available. */
  function saveDraft() {
    if (!currentDraft.name.trim()) {
      setError("Give this stock destination a name.");
      return;
    }
    if (!stockLocations.some((location) => location.locationId === currentDraft.locations.stock)) {
      setError("Select a stockpile end destination from the available locations.");
      return;
    }
    const missingActivity = activityLocationFields.find(
      ({ key }) =>
        !activityLocations.some((location) => location.locationId === currentDraft.locations[key]),
    );
    if (missingActivity) {
      setError(`Select a ${missingActivity.label.toLocaleLowerCase()}.`);
      return;
    }
    setError("");
    if (onSave(currentDraft) !== false) onOpenChange(false);
  }

  const content = (
    <StockpileDetailsContent
      draft={draft}
      activityLocations={activityLocations}
      stockLocations={stockLocations}
      productionGroups={productionGroups}
      error={error}
      locationsLoading={locationsLoading}
      locationsError={locationsError}
      onChange={setDraft}
    />
  );

  return (
    <PlannerStockpileDialogLayout
      open={open}
      onOpenChange={onOpenChange}
      title={stockpile ? "Edit stockpile details" : "Add stockpile details"}
      description="Set the name and stations for this stockpile."
      content={content}
      saveDisabled={
        locationsLoading
        || locationsError !== null
        || stockLocations.length === 0
        || activityLocations.length === 0
      }
      onAuto={() => {
        setDraft((current) =>
          current ? { ...current, groupAssignments: onAutoAssign(current) } : current,
        );
      }}
      onDefaultAll={() => {
        setDraft((current) => (current ? { ...current, groupAssignments: undefined } : current));
      }}
      onSave={saveDraft}
    />
  );
}

export function PlannerStockpileItemsDialog({
  stockpile,
  open,
  language,
  onOpenChange,
  onSave,
}: PlannerStockpileItemsDialogProps) {
  const [draft, setDraft] = useStockpileDraft(stockpile);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  if (!open || !draft) return null;
  const currentDraft = draft;

  function saveDraft() {
    setError("");
    const invalidItem = currentDraft.items
      .map((item) => ({
        item,
        rangeError: getStockpileRangeError(item.minQuantity, item.maxQuantity),
      }))
      .find(({ rangeError }) => rangeError !== undefined);
    if (invalidItem) {
      setError(`${invalidItem.item.name}: ${invalidItem.rangeError}`);
      return;
    }
    if (onSave(currentDraft) !== false) onOpenChange(false);
  }

  return (
    <PlannerStockpileDialogLayout
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setPending(false);
        onOpenChange(nextOpen);
      }}
      title="Edit stockpile items"
      saveDisabled={pending}
      description="Set the items and quantities for this stockpile."
      content={
        <StockpileItemsContent
          draft={draft}
          language={language}
          error={error}
          onError={setError}
          onChange={setDraft}
          onAddFitting={(fitting) => {
            setDraft((current) =>
              current
                ? { ...current, items: addStockpileFitting(current.items, fitting) }
                : current,
            );
          }}
          pending={pending}
          onPendingChange={setPending}
        />
      }
      onSave={saveDraft}
    />
  );
}

export type {
  ActivityLocationOption,
  PlannerStockpileDetailsDialogProps,
  PlannerStockpileItemsDialogProps,
  StockLocationOption,
};
