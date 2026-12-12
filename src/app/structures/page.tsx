"use client";

import { type SubmitEvent, useEffect, useId, useState } from "react";
import { useAppLanguage } from "../AppShell";
import { ArrowRight, ClipboardPaste, Pencil, Plus, Trash2 } from "lucide-react";
import PasteFittingDialog from "@/components/PasteFittingDialog";
import ResponsiveDialogDrawer from "@/components/ResponsiveDialogDrawer";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { toast } from "@/components/ui/toast";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  defaultLocations,
  type KnownStructure,
  type PlannerLocations,
} from "@/lib/planning/preferences";
import type { SdeLanguage } from "@/lib/reference/languages";
import {
  filterClientAssetsForPlanning,
  groupClientAssetsByLocation,
  loadClientAssets,
  loadClientSession,
} from "@/lib/client/requestCache";
import { fetchRigs } from "@/lib/reference/rigs";
import {
  fetchStructureTypes,
  type StructureSize,
  type StructureType,
} from "@/lib/reference/structureTypes";
import {
  assignPlannerLocationIds,
  loadStructures,
  reconcileStoredStructureIdentities,
  saveStructures,
} from "@/lib/planning/structureStore";
import {
  facilitySettingsKey,
  facilitySettingsName,
  supportsReactionSettings,
  type Facility,
} from "@/lib/planning/facilities";
import { formatLocationName } from "@/lib/reference/locationName";
import { publishFacilities, facilitySettingsFromStructures } from "@/lib/planning/facilitiesStore";
import {
  facilityServiceFromName,
  facilityServicesFromNames,
  type FacilityService,
} from "@/lib/planning/facilityServices";
import { refreshAllPlannerStockpileEfficiencies } from "@/lib/planning/reprocessingClient";
import { FittingSlot, type ResolvedFitting } from "@/lib/reference/fittings";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import styles from "../page.module.css";

type SystemMatch = { systemId: number; name: string; securityStatus?: number };
type EsiStructure = {
  structureId: number;
  name: string;
  systemId?: number;
  systemName?: string;
  securityStatus?: number;
  locationType: "structure" | "station";
  assetCount: number;
  personalAssetCount: number;
  corporationAssetCount: number;
  resolved: boolean;
  ownedByCorporation: boolean;
  type?: string;
  size?: StructureSize;
  rigs: string[];
  services?: Array<{ name: string; state: string }>;
  state?: string;
  fuelExpires?: string;
  totalCount: number;
  totalVolume: number;
  bonuses: Record<
    "manufacturing" | "research" | "reactions" | "invention",
    { me: number; te: number; cost: number }
  >;
};
type LocationSort =
  | "alphabetical"
  | "totalVolume"
  | "totalCount"
  | `${"manufacturing" | "research" | "reactions" | "invention"}-${"me" | "te" | "cost"}`;

type StructureListItem = {
  configured: KnownStructure | null;
  asset: EsiStructure | null;
  name: string;
  systemName?: string;
  type?: string;
  size?: StructureSize;
  rigs: string[];
};

function rigNamesForTypeIds(rigTypeIds: number[], rigNamesByTypeId: Record<number, string>) {
  return rigTypeIds.map((rigTypeId) => rigNamesByTypeId[rigTypeId] ?? String(rigTypeId));
}

function rigSlotsForTypeIds(rigTypeIds: number[], rigNamesByTypeId: Record<number, string>) {
  const rigNames = rigNamesForTypeIds(rigTypeIds, rigNamesByTypeId);
  return [0, 1, 2].map((index) => rigNames[index] ?? "No Rig");
}

const locationSortOptions: Array<{ value: LocationSort; label: string }> = [
  { value: "alphabetical", label: "Alphabetical" },
  { value: "totalVolume", label: "Total volume" },
  { value: "totalCount", label: "Total count" },
  { value: "manufacturing-me", label: "Manufacturing ME" },
  { value: "manufacturing-te", label: "Manufacturing TE" },
  { value: "manufacturing-cost", label: "Manufacturing job cost" },
  { value: "research-me", label: "Research ME" },
  { value: "research-te", label: "Research TE" },
  { value: "research-cost", label: "Research job cost" },
  { value: "reactions-me", label: "Reactions ME" },
  { value: "reactions-te", label: "Reactions TE" },
  { value: "reactions-cost", label: "Reactions job cost" },
  { value: "invention-me", label: "Invention ME" },
  { value: "invention-te", label: "Invention TE" },
  { value: "invention-cost", label: "Invention job cost" },
];

function formatPercent(value: number) {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}

function formatBonusSummary(label: string, bonuses: { me: number; te: number; cost: number }) {
  return `${label} ME ${formatPercent(bonuses.me)} / TE ${formatPercent(bonuses.te)} / Cost ${formatPercent(bonuses.cost)}`;
}

function hasBonus(bonuses: { me: number; te: number; cost: number }) {
  return bonuses.me !== 0 || bonuses.te !== 0 || bonuses.cost !== 0;
}

function visibleBonusSummaries(bonuses: EsiStructure["bonuses"]) {
  const summaries: Array<[string, EsiStructure["bonuses"][keyof EsiStructure["bonuses"]]]> = [
    ["MFG", bonuses.manufacturing],
    ["RES", bonuses.research],
    ["REA", bonuses.reactions],
    ["INV", bonuses.invention],
  ];
  return summaries.filter(([, activityBonuses]) => hasBonus(activityBonuses));
}

function structureMatchKey(systemName: string | undefined, structureName: string) {
  const prefix = systemName ? `${systemName} - ` : "";
  const normalizedName = structureName.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())
    ? structureName.slice(prefix.length)
    : structureName;
  return `${systemName ?? ""}::${normalizedName}`.trim().toLocaleLowerCase();
}

function normalizedStructureName(name: string) {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function sameRigTypeIds(left: number[] | undefined, right: number[] | undefined) {
  const leftIds = left ?? [];
  const rightIds = right ?? [];
  return (
    leftIds.length === rightIds.length
    && leftIds.every((rigTypeId, index) => rigTypeId === rightIds[index])
  );
}

export default function LocationsPage() {
  const { language } = useAppLanguage();
  const [structureTypes, setStructureTypes] = useState<StructureType[]>([]);
  const [locations, setLocations] = useState<PlannerLocations>(() => ({
    ...defaultLocations,
    structures: [],
  }));
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingStructure, setEditingStructure] = useState<KnownStructure | null>(null);
  const [rigOptionsBySize, setRigOptionsBySize] = useState<Record<StructureSize, string[]>>({
    Small: [],
    Medium: [],
    Large: [],
    "Extra Large": [],
  });
  const [rigTypeIdsByName, setRigTypeIdsByName] = useState<Record<string, number | undefined>>({});
  const [rigNamesByTypeId, setRigNamesByTypeId] = useState<Record<number, string>>({});
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [esiStructures, setEsiStructures] = useState<EsiStructure[]>([]);
  const [esiConnected, setEsiConnected] = useState(false);
  const [, setEsiRateLimitedUntil] = useState<string | null>(null);
  const [locationSort, setLocationSort] = useState<LocationSort>("alphabetical");
  const typeForName = (name: string): StructureType | undefined =>
    structureTypes.find((structure) => structure.name === name);
  useEffect(() => {
    fetchStructureTypes(language)
      .then(setStructureTypes)
      .catch(() => {
        setStructureTypes([]);
      });
  }, [language]);
  useEffect(() => {
    let cancelled = false;

    async function loadKnownStructures() {
      try {
        const structures = await loadStructures();
        if (!cancelled) {
          setLocations((current) => ({ ...current, structures }));
        }
      }
      catch {}
    }

    void loadKnownStructures();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    loadClientSession()
      .then((data: { authenticated?: boolean; characters?: unknown[] }) => {
        if (!cancelled) setEsiConnected(Boolean(data.authenticated && data.characters?.length));
      })
      .catch(() => {
        if (!cancelled) setEsiConnected(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!esiConnected) return;
    let cancelled = false;
    let loadRevision = 0;
    function isLoadCancelled(revision: number) {
      return cancelled || revision !== loadRevision;
    }

    async function loadEsiStructures() {
      const revision = ++loadRevision;
      try {
        const data = await loadClientAssets(language);
        if (isLoadCancelled(revision)) return;
        const facilities = data.facilities ?? [];
        setFacilities(facilities);
        const facilitiesByLocationId = new Map(
          facilities.map((facility) => [facility.id, facility]),
        );
        const esiLocations = groupClientAssetsByLocation(filterClientAssetsForPlanning(data))
          .filter(
            (
              location,
            ): location is typeof location & {
              locationType: "structure";
            } => location.locationType === "structure",
          )
          .map((location): EsiStructure => {
            const facility = facilitiesByLocationId.get(location.locationId);
            const manufacturing = facility?.activities.manufacturing;
            const research = facility?.activities.meResearch;
            const reactions = facility?.activities.reactions;
            const invention = facility?.activities.invention;
            return {
              structureId: location.locationId,
              name: location.name,
              locationType: location.locationType,
              systemId: location.systemId,
              systemName: location.systemName,
              securityStatus: location.securityStatus,
              type: location.typeId
                ? (
                    structureTypes.find((structure) => structure.typeId === location.typeId)?.name
                    ?? `Type ${location.typeId}`
                  )
                : undefined,
              assetCount: location.assetCount,
              personalAssetCount: location.personalAssetCount,
              corporationAssetCount: location.corporationAssetCount,
              resolved: location.resolved,
              ownedByCorporation: false,
              rigs: [],
              totalCount: location.totalCount,
              totalVolume: location.totalVolume,
              bonuses: {
                manufacturing: {
                  me: manufacturing?.materialConsumption ?? 0,
                  te: manufacturing?.jobDuration ?? 0,
                  cost: manufacturing?.jobCost ?? 0,
                },
                research: {
                  me: research?.materialConsumption ?? 0,
                  te: research?.jobDuration ?? 0,
                  cost: research?.jobCost ?? 0,
                },
                reactions: {
                  me: reactions?.materialConsumption ?? 0,
                  te: reactions?.jobDuration ?? 0,
                  cost: reactions?.jobCost ?? 0,
                },
                invention: {
                  me: invention?.materialConsumption ?? 0,
                  te: invention?.jobDuration ?? 0,
                  cost: invention?.jobCost ?? 0,
                },
              },
            };
          });
        setEsiStructures(esiLocations);
        try {
          const known = await loadStructures();
          const reconciliation = await reconcileStoredStructureIdentities(
            esiLocations.map((location) => ({
              structureId: location.structureId,
              name: location.name,
              systemId: location.systemId,
              systemName: location.systemName,
              type: location.type,
            })),
            known,
          );
          if (isLoadCancelled(revision)) return;
          if (reconciliation.locationIdMap.size > 0) {
            setLocations((current) => ({
              ...current,
              structures: reconciliation.structures,
            }));
          }
        }
        catch (error) {
          console.error("Could not reconcile local structures with cached ESI structures.", error);
        }
      }
      catch {
        if (!cancelled && revision === loadRevision) setEsiStructures([]);
      }
    }

    const handleRefresh = (event: Event) => {
      const detail = (event as CustomEvent<{ rateLimitedUntil?: string | null }>).detail;
      setEsiRateLimitedUntil(detail.rateLimitedUntil ?? null);
      void loadEsiStructures();
    };
    window.addEventListener("assembly-line-esi-refreshed", handleRefresh);
    const handleFacilitiesChanged = () => {
      void loadEsiStructures();
    };
    window.addEventListener("assembly-line-facilities-changed", handleFacilitiesChanged);
    void loadEsiStructures();
    return () => {
      cancelled = true;
      window.removeEventListener("assembly-line-esi-refreshed", handleRefresh);
      window.removeEventListener("assembly-line-facilities-changed", handleFacilitiesChanged);
    };
  }, [esiConnected, language, structureTypes]);

  useEffect(() => {
    fetchRigs(language)
      .then((rigs) => {
        const options: Record<StructureSize, string[]> = {
          Small: ["No Rig"],
          Medium: ["No Rig"],
          Large: ["No Rig"],
          "Extra Large": ["No Rig"],
        };
        for (const rig of rigs) options[rig.size].push(rig.name);
        setRigOptionsBySize(options);
        setRigTypeIdsByName(Object.fromEntries(rigs.map((rig) => [rig.name, rig.typeId])));
        setRigNamesByTypeId(Object.fromEntries(rigs.map((rig) => [rig.typeId, rig.name])));
      })
      .catch(() => {
        setRigOptionsBySize({ Small: [], Medium: [], Large: [], "Extra Large": [] });
      });
  }, [language]);

  function sharedRigEntry(
    systemId: number | undefined,
    systemName: string | undefined,
    name: string,
  ) {
    if (!systemId) return undefined;
    const key = facilitySettingsKey(systemId, facilitySettingsName(systemName, name));
    return facilities.find(
      (facility) => facilitySettingsKey(facility.systemId, facility.name) === key,
    );
  }

  function sharedRigNames(
    systemId: number | undefined,
    systemName: string | undefined,
    name: string,
  ) {
    const entry = sharedRigEntry(systemId, systemName, name);
    if (!entry) return null;
    return entry.rigTypeIds.map((rigTypeId) => rigNamesByTypeId[rigTypeId] ?? String(rigTypeId));
  }

  // The collection rig map is shared by every session, so it wins over the local copy.
  const knownStructures = locations.structures.map((structure) => {
    const entry = sharedRigEntry(structure.systemId, structure.systemName, structure.name);
    if (!entry || sameRigTypeIds(structure.rigTypeIds, entry.rigTypeIds)) return structure;
    return {
      ...structure,
      rigTypeIds: entry.rigTypeIds,
    };
  });

  const knownStructuresByKey = new Map<string, KnownStructure>();
  for (const structure of knownStructures) {
    knownStructuresByKey.set(structureMatchKey(structure.systemName, structure.name), structure);
    knownStructuresByKey.set(structureMatchKey(undefined, structure.name), structure);
  }

  function findLocalOverride(esiStructure: EsiStructure) {
    return (
      knownStructures.find((known) => known.esiStructureId === esiStructure.structureId)
      ?? knownStructuresByKey.get(structureMatchKey(esiStructure.systemName, esiStructure.name))
      ?? knownStructuresByKey.get(structureMatchKey(undefined, esiStructure.name))
      ?? knownStructures.find((known) => {
        const esiName = normalizedStructureName(esiStructure.name);
        const localNames = [
          known.name,
          known.systemName ? `${known.systemName} - ${known.name}` : "",
        ];
        return localNames.some((name) => name && normalizedStructureName(name) === esiName);
      })
    );
  }

  const displayedEsiStructures = esiStructures.map((structure) => {
    if (structure.locationType !== "structure") return structure;
    const localOverride = findLocalOverride(structure);
    const rigs =
      (localOverride ? rigNamesForTypeIds(localOverride.rigTypeIds, rigNamesByTypeId) : undefined)
      ?? sharedRigNames(structure.systemId, structure.systemName, structure.name);
    return rigs ? { ...structure, rigs } : structure;
  });
  const assetsByKnownStructureId = new Map(
    displayedEsiStructures
      .map((structure) => [findLocalOverride(structure)?.id, structure] as const)
      .filter((entry): entry is [string, EsiStructure] => entry[0] !== undefined),
  );
  const matchedAssetIds = new Set(
    assetsByKnownStructureId.values().map((structure) => structure.structureId),
  );
  const structureListItems: StructureListItem[] = [
    ...knownStructures.map((structure) => {
      const asset = assetsByKnownStructureId.get(structure.id) ?? null;
      return {
        configured: structure,
        asset,
        name: structure.name,
        systemName: structure.systemName,
        type: structure.type,
        size: structure.size,
        rigs: asset?.rigs ?? rigNamesForTypeIds(structure.rigTypeIds, rigNamesByTypeId),
      };
    }),
    ...displayedEsiStructures
      .filter((structure) => !matchedAssetIds.has(structure.structureId))
      .map((asset) => ({
        configured: null,
        asset,
        name: asset.name,
        systemName: asset.systemName,
        type: asset.type,
        size: asset.size,
        rigs: asset.rigs,
      })),
  ];
  const sortedStructureListItems = [...structureListItems].sort((left, right) => {
    if (locationSort === "alphabetical") return left.name.localeCompare(right.name);
    if (locationSort === "totalVolume") {
      return (right.asset?.totalVolume ?? 0) - (left.asset?.totalVolume ?? 0);
    }
    if (locationSort === "totalCount") {
      return (right.asset?.totalCount ?? 0) - (left.asset?.totalCount ?? 0);
    }
    const [activity, metric] = locationSort.split("-") as [
      "manufacturing" | "research" | "reactions" | "invention",
      "me" | "te" | "cost",
    ];
    return (
      (right.asset?.bonuses[activity][metric] ?? 0) - (left.asset?.bonuses[activity][metric] ?? 0)
    );
  });

  function openAddDialog() {
    setEditingStructure(null);
    setIsDialogOpen(true);
  }

  function openEsiEditDialog(esiStructure: EsiStructure) {
    if (esiStructure.locationType !== "structure") return;
    const localOverride = findLocalOverride(esiStructure);
    const type = typeForName(localOverride?.type ?? esiStructure.type ?? "");
    if (!type) return;
    const localSystemName = localOverride?.systemName;
    const localSystemId = localOverride?.systemId;
    const systemName =
      localSystemName && localSystemName.length > 0
        ? localSystemName
        : (esiStructure.systemName ?? "");
    const systemId =
      localSystemId !== undefined && localSystemId !== 0
        ? localSystemId
        : (esiStructure.systemId ?? 0);
    setEditingStructure({
      id: localOverride?.id ?? `esi:${esiStructure.structureId}`,
      esiStructureId: esiStructure.structureId,
      systemId,
      systemName,
      securityStatus: localOverride?.securityStatus ?? esiStructure.securityStatus,
      type: type.name,
      typeId: type.typeId,
      size: esiStructure.size ?? type.size,
      sizeId: type.sizeId,
      name: localOverride?.name ?? esiStructure.name,
      rigTypeIds:
        localOverride?.rigTypeIds
        ?? sharedRigEntry(esiStructure.systemId, esiStructure.systemName, esiStructure.name)
          ?.rigTypeIds
        ?? [],
      allowStandardBuilds: localOverride?.allowStandardBuilds,
      allowCapitalBuilds: localOverride?.allowCapitalBuilds,
      allowReprocessing: localOverride?.allowReprocessing,
      allowReactionBuilds: localOverride?.allowReactionBuilds,
      allowBiochemicalReactions: localOverride?.allowBiochemicalReactions,
      allowCompositeReactions: localOverride?.allowCompositeReactions,
      allowHybridReactions: localOverride?.allowHybridReactions,
      allowInvention: localOverride?.allowInvention,
      allowResearch: localOverride?.allowResearch,
      jobTypes: localOverride?.jobTypes,
      settingsLastModified: localOverride?.settingsLastModified,
    });
    setIsDialogOpen(true);
  }

  function removeStructure(id: string) {
    const structures = locations.structures.filter((structure) => structure.id !== id);
    setLocations((current) => ({
      ...current,
      structures,
    }));
    void saveStructures(structures);
  }

  return (
    <>
      <div className={`${styles.pageIntro} ${styles.locationsPageIntro}`}>
        <div>
          <p className="eyebrow">CONFIGURATION / OPERATIONS</p>
          <h1>Structures</h1>
          <p className={styles.subtitle}>Maintain the structures you use for production.</p>
        </div>
      </div>
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <p className={styles.panelKicker}>01 / STRUCTURES</p>
            <h2>Known Structures</h2>
          </div>
          <div className={styles.locationControls}>
            <div className="flex min-w-0 items-center gap-2">
              <Label htmlFor="structures-sort">Sort</Label>
              <Select
                aria-label="Sort structures"
                value={locationSort}
                onValueChange={(value) => {
                  if (value !== null) setLocationSort(value);
                }}
                items={locationSortOptions}
              >
                <SelectTrigger id="structures-sort" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {locationSortOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              className={`actionButton ${styles.importButton}`}
              onClick={openAddDialog}
              disabled={structureTypes.length === 0}
            >
              <Plus aria-hidden="true" />
              <span>Add structure</span>
            </Button>
            <span className={styles.panelDescription}>{structureListItems.length} found</span>
          </div>
        </div>
        {structureListItems.length === 0 ? (
          <Empty className={styles.emptyBuildList}>
            <EmptyDescription>
              No known structures. Add a structure to make it available in Assets.
            </EmptyDescription>
          </Empty>
        ) : (
          <div className={styles.knownStructureList}>
            {sortedStructureListItems.map((item) => {
              const structure = item.asset;
              const knownStructure = item.configured;
              return (
                <div
                  className={styles.knownStructure}
                  key={knownStructure?.id ?? structure?.structureId}
                >
                  <span>
                    <strong>{formatLocationName(item.systemName, item.name)}</strong>
                    <span className={styles.knownStructureMeta}>
                      <small>
                        {item.type ?? "Structure"}
                        {item.size ? ` · ${item.size}` : ""} ·{" "}
                        {item.rigs.filter((rig) => rig !== "No Rig").length} rig
                        {item.rigs.filter((rig) => rig !== "No Rig").length === 1 ? "" : "s"}
                        {structure
                          ? ` · ${structure.assetCount.toLocaleString()} records · ${structure.totalCount.toLocaleString()} quantity · ${structure.totalVolume.toLocaleString(undefined, { maximumFractionDigits: 2 })} m³ volume · ${structure.personalAssetCount.toLocaleString()} character · ${structure.corporationAssetCount.toLocaleString()} corp`
                          : " · No asset data"}
                        {structure?.state ? ` · ${structure.state}` : ""}
                        {structure?.services?.length
                          ? ` · ${structure.services.filter((service) => service.state === "online").length} services online`
                          : ""}
                        {structure?.fuelExpires
                          ? ` · Fuel expires ${new Date(structure.fuelExpires).toLocaleDateString()}`
                          : ""}
                        {structure && !structure.resolved ? " · Name or metadata unavailable" : ""}
                      </small>
                      {structure && visibleBonusSummaries(structure.bonuses).length > 0 && (
                        <small className={styles.locationBonusLine}>
                          {visibleBonusSummaries(structure.bonuses).map(
                            ([label, bonuses], index) => (
                              <span key={label}>
                                {index > 0 ? " · " : ""}
                                {formatBonusSummary(label, bonuses)}
                              </span>
                            ),
                          )}
                        </small>
                      )}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={`actionButton ${styles.importButton}`}
                    aria-label={`Edit ${item.name}`}
                    title={`Edit ${item.name}`}
                    onClick={() => {
                      if (knownStructure) setEditingStructure(knownStructure);
                      else if (structure) openEsiEditDialog(structure);
                      setIsDialogOpen(true);
                    }}
                  >
                    <Pencil aria-hidden="true" />
                    <span className={styles.structureActionLabel}>Edit</span>
                  </button>
                  {knownStructure && (
                    <button
                      type="button"
                      className={`actionButton ${styles.remove}`}
                      aria-label={`Remove ${knownStructure.name}`}
                      onClick={() => {
                        removeStructure(knownStructure.id);
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      <span className={styles.structureActionLabel}>Delete</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      {isDialogOpen && (
        <StructureDialog
          language={language}
          structureTypes={structureTypes}
          structure={editingStructure}
          rigOptionsBySize={rigOptionsBySize}
          rigTypeIdsByName={rigTypeIdsByName}
          rigNamesByTypeId={rigNamesByTypeId}
          onCancel={() => {
            setIsDialogOpen(false);
          }}
          onSave={(structure) => {
            const previous = knownStructures.find((current) => current.id === structure.id);
            const rigConfigurationChanged =
              previous === undefined
                ? structure.rigTypeIds.length > 0
                : !sameRigTypeIds(previous.rigTypeIds, structure.rigTypeIds);
            const structures = assignPlannerLocationIds(
              previous !== undefined
                ? knownStructures.map((current) =>
                    current.id === structure.id ? structure : current,
                  )
                : [...knownStructures, structure],
            );
            setLocations((current) => ({
              ...current,
              structures,
            }));
            void saveStructures(structures);
            void publishFacilities(facilitySettingsFromStructures(structures), language)
              .then(async (nextSettings) => {
                setFacilities((currentFacilities) =>
                  currentFacilities.map((facility) => {
                    const key = facilitySettingsKey(facility.systemId, facility.name);
                    if (!Object.prototype.hasOwnProperty.call(nextSettings.facilities, key)) {
                      return facility;
                    }
                    return { ...facility, rigTypeIds: nextSettings.facilities[key].rigTypeIds };
                  }),
                );
                if (rigConfigurationChanged) {
                  await refreshAllPlannerStockpileEfficiencies(language);
                }
              })
              .catch((error: unknown) => {
                toast.add({
                  type: "error",
                  description:
                    error instanceof Error ? error.message : "Could not save facility settings.",
                });
              });
            setIsDialogOpen(false);
            setEditingStructure(null);
          }}
        />
      )}
    </>
  );
}

function StructureDialog({
  language,
  structureTypes,
  onCancel,
  onSave,
  structure,
  rigOptionsBySize,
  rigTypeIdsByName,
  rigNamesByTypeId,
}: {
  language: SdeLanguage;
  structureTypes: StructureType[];
  onCancel: () => void;
  onSave: (structure: KnownStructure) => void;
  structure: KnownStructure | null;
  rigOptionsBySize: Record<StructureSize, string[]>;
  rigTypeIdsByName: Record<string, number | undefined>;
  rigNamesByTypeId: Record<number, string>;
}) {
  const [systemName, setSystemName] = useState(structure?.systemName ?? "");
  const [system, setSystem] = useState<SystemMatch | null>(
    structure && structure.systemId > 0
      ? {
          systemId: structure.systemId,
          name: structure.systemName,
          securityStatus: structure.securityStatus,
        }
      : null,
  );
  const [suggestions, setSuggestions] = useState<SystemMatch[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isFittingDialogOpen, setIsFittingDialogOpen] = useState(false);
  const formId = useId();
  const systemAnchor = useComboboxAnchor();
  const [type, setType] = useState(structure?.type ?? structureTypes[0].name);
  const [name, setName] = useState(structure?.name ?? "");
  const [fittingWarning, setFittingWarning] = useState("");
  const [rigs, setRigs] = useState(
    structure
      ? rigSlotsForTypeIds(structure.rigTypeIds, rigNamesByTypeId)
      : ["No Rig", "No Rig", "No Rig"],
  );
  const [allowStandardBuilds, setAllowStandardBuilds] = useState(
    structure?.allowStandardBuilds ?? true,
  );
  const [allowCapitalBuilds, setAllowCapitalBuilds] = useState(
    structure?.allowCapitalBuilds ?? false,
  );
  const [allowSupercapitalBuilds, setAllowSupercapitalBuilds] = useState(
    structure?.allowSupercapitalBuilds ?? false,
  );
  const [allowReprocessing, setAllowReprocessing] = useState(structure?.allowReprocessing ?? true);
  const [allowReactionBuilds, setAllowReactionBuilds] = useState(
    structure?.allowReactionBuilds ?? true,
  );
  const [allowBiochemicalReactions, setAllowBiochemicalReactions] = useState(
    structure?.allowBiochemicalReactions ?? structure?.allowReactionBuilds ?? true,
  );
  const [allowCompositeReactions, setAllowCompositeReactions] = useState(
    structure?.allowCompositeReactions ?? structure?.allowReactionBuilds ?? true,
  );
  const [allowHybridReactions, setAllowHybridReactions] = useState(
    structure?.allowHybridReactions ?? structure?.allowReactionBuilds ?? true,
  );
  const [allowInvention, setAllowInvention] = useState(structure?.allowInvention ?? true);
  const [allowResearch, setAllowResearch] = useState(structure?.allowResearch ?? true);
  const [jobTypes, setJobTypes] = useState(() => ({
    standard: String(structure?.jobTypes?.standard ?? 0),
    capital: String(structure?.jobTypes?.capital ?? 0),
    supercapital: String(structure?.jobTypes?.supercapital ?? 0),
    reprocessing: String(structure?.jobTypes?.reprocessing ?? 0),
    reactions: String(structure?.jobTypes?.reactions ?? 0),
    biochemical: String(structure?.jobTypes?.biochemical ?? 0),
    composite: String(structure?.jobTypes?.composite ?? 0),
    hybrid: String(structure?.jobTypes?.hybrid ?? 0),
    invention: String(structure?.jobTypes?.invention ?? 0),
    research: String(structure?.jobTypes?.research ?? 0),
  }));
  const taxRate = (jobType: keyof typeof jobTypes) => jobTypes[jobType];
  const numericTaxRate = (jobType: keyof typeof jobTypes) => {
    const value = Number(jobTypes[jobType]);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  };
  const setTaxRate = (jobType: keyof typeof jobTypes, value: string) => {
    setJobTypes((current) => ({ ...current, [jobType]: value }));
  };
  const selectedType = structureTypes.find((structureType) => structureType.name === type);
  const reactionsAllowed = supportsReactionSettings(
    selectedType?.typeId,
    system?.securityStatus ?? structure?.securityStatus,
  );

  function applyFitting(fitting: ResolvedFitting) {
    if (!selectedType) return;
    const resolvedItems = fitting.items.map((item, index) => ({
      item,
      typeId: fitting.fitting.items[index]?.type_id,
    }));
    const fittingRigs = Array.from(
      { length: 3 },
      (_, index) => {
        const rigTypeId = resolvedItems.find(
          ({ item }) => item.slot === FittingSlot.Rig && item.slotIndex === index,
        )?.typeId;
        const rigName = rigNamesByTypeId[rigTypeId ?? 0];
        return rigName && rigOptionsBySize[selectedType.size].includes(rigName)
          ? rigName
          : "No Rig";
      },
    );
    const serviceItems = fitting.items.filter((item) => item.slot === FittingSlot.Service);
    const unsupportedServices = serviceItems
      .map((item) => item.name)
      .filter((serviceName) => facilityServiceFromName(serviceName) === null);
    const services = facilityServicesFromNames(serviceItems.map((item) => item.name));
    const hasService = (service: FacilityService) => services.has(service);

    setRigs(fittingRigs);
    setFittingWarning(
      unsupportedServices.length > 0
        ? `Ignored unsupported structure services: ${unsupportedServices.join(", ")}.`
        : "",
    );
    setAllowStandardBuilds(hasService("standard"));
    setAllowCapitalBuilds(hasService("capital"));
    setAllowSupercapitalBuilds(hasService("supercapital"));
    setAllowReprocessing(hasService("reprocessing"));
    setAllowReactionBuilds(
      hasService("biochemical") || hasService("composite") || hasService("hybrid"),
    );
    setAllowBiochemicalReactions(hasService("biochemical"));
    setAllowCompositeReactions(hasService("composite"));
    setAllowHybridReactions(hasService("hybrid"));
    setAllowInvention(hasService("invention"));
    setAllowResearch(hasService("research"));
    setIsFittingDialogOpen(false);
  }

  useEffect(() => {
    if (!system || system.securityStatus !== undefined) return;
    let cancelled = false;
    void fetch(`/api/reference/systems?systemId=${system.systemId}&language=${language}`)
      .then((response) => response.json() as Promise<{ item?: SystemMatch | null }>)
      .then((data) => {
        if (!cancelled && data.item) setSystem(data.item);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [language, system]);

  useEffect(() => {
    if (systemName.trim().length < 2 || !isOpen) return;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        void fetch(
          `/api/reference/systems?query=${encodeURIComponent(systemName)}&language=${language}`,
          { signal: controller.signal },
        )
          .then((response) => response.json() as Promise<{ items?: SystemMatch[] }>)
          .then((data) => {
            setSuggestions(data.items ?? []);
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

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!system || !name.trim() || !selectedType) return;
    const savedJobTypes = {
      standard: numericTaxRate("standard"),
      capital: numericTaxRate("capital"),
      supercapital: numericTaxRate("supercapital"),
      reprocessing: numericTaxRate("reprocessing"),
      reactions: numericTaxRate("reactions"),
      biochemical: reactionsAllowed ? numericTaxRate("biochemical") : 0,
      composite: reactionsAllowed ? numericTaxRate("composite") : 0,
      hybrid: reactionsAllowed ? numericTaxRate("hybrid") : 0,
      invention: numericTaxRate("invention"),
      research: numericTaxRate("research"),
    };
    const reactionSettings = reactionsAllowed
      ? {
          allowBiochemicalReactions,
          allowCompositeReactions,
          allowHybridReactions,
        }
      : {
          allowBiochemicalReactions: false,
          allowCompositeReactions: false,
          allowHybridReactions: false,
        };
    onSave({
      id: structure?.id ?? `local:${crypto.randomUUID()}`,
      systemId: system.systemId,
      systemName: system.name,
      securityStatus: system.securityStatus,
      type,
      typeId: selectedType.typeId,
      size: selectedType.size,
      sizeId: selectedType.sizeId,
      name: name.trim(),
      rigTypeIds: rigs.flatMap((rig) => {
        const rigTypeId = rigTypeIdsByName[rig] ?? (/^\d+$/.test(rig) ? Number(rig) : undefined);
        return rigTypeId === undefined ? [] : [rigTypeId];
      }),
      allowStandardBuilds,
      allowCapitalBuilds,
      allowSupercapitalBuilds,
      allowReprocessing,
      allowReactionBuilds,
      allowInvention,
      allowResearch,
      ...reactionSettings,
      jobTypes: savedJobTypes,
      settingsLastModified: new Date().toISOString(),
      ...(structure?.esiStructureId ? { esiStructureId: structure.esiStructureId } : {}),
    });
  }

  if (!selectedType) return null;

  const footer = (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {fittingWarning && (
        <Alert>
          <AlertDescription>{fittingWarning}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button form={formId} type="submit" disabled={!system || !name.trim()}>
          {structure ? "Save structure" : "Add structure"}
          <ArrowRight data-icon="inline-end" />
        </Button>
      </div>
    </div>
  );

  return (
    <>
      <ResponsiveDialogDrawer
        open
        onOpenChange={(open) => {
          if (!open) onCancel();
        }}
        title={structure ? "Edit structure" : "Add structure"}
        description="Use the options below to manually define this location. Alternatively, paste the fitting from the game client to automatically set the Rigs and Services."
        headerContent={
          <Button
            type="button"
            variant="outline"
            className="mt-2 self-start"
            onClick={() => {
              setIsFittingDialogOpen(true);
            }}
          >
            <ClipboardPaste data-icon="inline-start" />
            Paste fitting
          </Button>
        }
        dialogClassName={styles.importModal}
        dialogFooterContent={footer}
        drawerFooterContent={footer}
      >
        <form id={formId} onSubmit={submit}>
          <div>
            <FieldGroup>
              <Field>
                <FieldLabel>SYSTEM</FieldLabel>
                <div ref={systemAnchor}>
                  <Combobox
                    open={isOpen && systemName.trim().length >= 2}
                    inputValue={systemName}
                    onOpenChange={setIsOpen}
                    onInputValueChange={(value, eventDetails) => {
                      if (eventDetails.reason !== "input-change") return;
                      setSystem(null);
                      setSystemName(value);
                      setIsOpen(true);
                    }}
                    onValueChange={(value) => {
                      const match = suggestions.find(
                        (item) => String(item.systemId) === String(value),
                      );
                      if (match) {
                        setSystem(match);
                        setSystemName(match.name);
                        setIsOpen(false);
                      }
                    }}
                  >
                    <ComboboxInput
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
                          suggestions.map((match) => (
                            <ComboboxItem key={match.systemId} value={String(match.systemId)}>
                              <span>{match.name}</span>
                              <small>System ID {match.systemId}</small>
                            </ComboboxItem>
                          ))
                        ) : (
                          <ComboboxEmpty>No matching systems.</ComboboxEmpty>
                        )}
                      </ComboboxList>
                    </ComboboxContent>
                  </Combobox>
                </div>
              </Field>
              <StructureSelect
                label="STRUCTURE TYPE"
                value={type}
                options={structureTypes.map((option) => ({
                  value: option.name,
                  label: `${option.name} (${option.size})`,
                }))}
                onChange={(value) => {
                  const nextType = structureTypes.find(
                    (structureType) => structureType.name === value,
                  );
                  if (!nextType) return;
                  setType(nextType.name);
                  setRigs((current) =>
                    current.map((rig) => {
                      if (
                        rig === "No Rig"
                        || rigOptionsBySize[nextType.size].includes(rig)
                        || rigTypeIdsByName[rig] === undefined
                      ) return rig;
                      return "No Rig";
                    }),
                  );
                }}
              />
              <Field>
                <FieldLabel htmlFor="structure-name">NAME</FieldLabel>
                <div>
                  <Input
                    id="structure-name"
                    required
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                    }}
                    placeholder="e.g. Assembly Bay Alpha"
                    aria-label="Structure name"
                  />
                </div>
              </Field>
              {rigs.map((rig, index) => {
                const options = rigOptionsBySize[selectedType.size]
                  .filter((option) => option !== "No Rig")
                  .map((option) => ({ value: option, label: option }));
                if (rig !== "No Rig" && !options.some((option) => option.value === rig)) {
                  options.push({ value: rig, label: `Rig ${rig}` });
                }
                return (
                  <StructureSelect
                    key={index}
                    label={`RIG ${index + 1}`}
                    value={rig}
                    options={[{ value: "No Rig", label: "No Rig" }, ...options]}
                    onChange={(value) => {
                      setRigs((current) =>
                        current.map((currentRig, rigIndex) =>
                          rigIndex === index ? value : currentRig,
                        ),
                      );
                    }}
                  />
                );
              })}
            </FieldGroup>
            <div className={styles.constructionGrid}>
              <div className={styles.constructionGridHeader} aria-hidden="true">
                <span />
                <span>ENABLED</span>
                <span>TAX RATE</span>
              </div>
              <div className={styles.constructionGridRow}>
                <span>REPROCESSING</span>
                <ActivitySwitch
                  label="reprocessing"
                  checked={allowReprocessing}
                  onCheckedChange={setAllowReprocessing}
                />
                <TaxRateInput
                  label="Reprocessing"
                  value={taxRate("reprocessing")}
                  onChange={(value) => {
                    setTaxRate("reprocessing", value);
                  }}
                />
              </div>
              <div className={styles.constructionGridRow}>
                <span>STANDARD MANUFACTURING</span>
                <ActivitySwitch
                  label="standard manufacturing"
                  checked={allowStandardBuilds}
                  onCheckedChange={setAllowStandardBuilds}
                />
                <TaxRateInput
                  label="Standard manufacturing"
                  value={taxRate("standard")}
                  onChange={(value) => {
                    setTaxRate("standard", value);
                  }}
                />
              </div>
              <div className={styles.constructionGridRow}>
                <span>CAPITAL MANUFACTURING</span>
                <ActivitySwitch
                  label="capital manufacturing"
                  checked={allowCapitalBuilds}
                  onCheckedChange={setAllowCapitalBuilds}
                />
                <TaxRateInput
                  label="Capital manufacturing"
                  value={taxRate("capital")}
                  onChange={(value) => {
                    setTaxRate("capital", value);
                  }}
                />
              </div>
              <div className={styles.constructionGridRow}>
                <span>SUPERCAPITAL MANUFACTURING</span>
                <ActivitySwitch
                  label="supercapital manufacturing"
                  checked={allowSupercapitalBuilds}
                  onCheckedChange={setAllowSupercapitalBuilds}
                />
                <TaxRateInput
                  label="Supercapital manufacturing"
                  value={taxRate("supercapital")}
                  onChange={(value) => {
                    setTaxRate("supercapital", value);
                  }}
                />
              </div>
              <div
                className={`${styles.constructionGridRow} ${
                  !reactionsAllowed ? styles.constructionGridRowDisabled : ""
                }`}
              >
                <span>BIOCHEMICAL REACTIONS</span>
                <ActivitySwitch
                  label="biochemical reactions"
                  checked={reactionsAllowed && allowBiochemicalReactions}
                  disabled={!reactionsAllowed}
                  onCheckedChange={setAllowBiochemicalReactions}
                />
                <TaxRateInput
                  label="Biochemical reaction"
                  value={reactionsAllowed ? taxRate("biochemical") : "0.0"}
                  disabled={!reactionsAllowed}
                  onChange={(value) => {
                    setTaxRate("biochemical", value);
                  }}
                />
              </div>
              <div
                className={`${styles.constructionGridRow} ${
                  !reactionsAllowed ? styles.constructionGridRowDisabled : ""
                }`}
              >
                <span>COMPOSITE REACTIONS</span>
                <ActivitySwitch
                  label="composite reactions"
                  checked={reactionsAllowed && allowCompositeReactions}
                  disabled={!reactionsAllowed}
                  onCheckedChange={setAllowCompositeReactions}
                />
                <TaxRateInput
                  label="Composite reaction"
                  value={reactionsAllowed ? taxRate("composite") : "0.0"}
                  disabled={!reactionsAllowed}
                  onChange={(value) => {
                    setTaxRate("composite", value);
                  }}
                />
              </div>
              <div
                className={`${styles.constructionGridRow} ${
                  !reactionsAllowed ? styles.constructionGridRowDisabled : ""
                }`}
              >
                <span>HYBRID REACTIONS</span>
                <ActivitySwitch
                  label="hybrid reactions"
                  checked={reactionsAllowed && allowHybridReactions}
                  disabled={!reactionsAllowed}
                  onCheckedChange={setAllowHybridReactions}
                />
                <TaxRateInput
                  label="Hybrid reaction"
                  value={reactionsAllowed ? taxRate("hybrid") : "0.0"}
                  disabled={!reactionsAllowed}
                  onChange={(value) => {
                    setTaxRate("hybrid", value);
                  }}
                />
              </div>
              <div className={styles.constructionGridRow}>
                <span>INVENTION</span>
                <ActivitySwitch
                  label="invention"
                  checked={allowInvention}
                  onCheckedChange={setAllowInvention}
                />
                <TaxRateInput
                  label="Invention"
                  value={taxRate("invention")}
                  onChange={(value) => {
                    setTaxRate("invention", value);
                  }}
                />
              </div>
              <div className={styles.constructionGridRow}>
                <span>RESEARCH</span>
                <ActivitySwitch
                  label="research"
                  checked={allowResearch}
                  onCheckedChange={setAllowResearch}
                />
                <TaxRateInput
                  label="Research"
                  value={taxRate("research")}
                  onChange={(value) => {
                    setTaxRate("research", value);
                  }}
                />
              </div>
            </div>
          </div>
        </form>
      </ResponsiveDialogDrawer>
      {isFittingDialogOpen && (
        <PasteFittingDialog
          language={language}
          onCancel={() => {
            setIsFittingDialogOpen(false);
          }}
          onImport={applyFitting}
        />
      )}
    </>
  );
}

function StructureSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  const selectId = useId();

  return (
    <Field>
      <FieldLabel htmlFor={selectId}>{label}</FieldLabel>
      <Select
        value={value}
        onValueChange={(nextValue) => {
          if (nextValue) onChange(nextValue);
        }}
      >
        <SelectTrigger id={selectId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

function ActivitySwitch({
  label,
  checked,
  disabled = false,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <Switch
      size="default"
      checked={checked}
      disabled={disabled}
      aria-label={`Enable ${label.toLocaleLowerCase()}`}
      onCheckedChange={onCheckedChange}
    />
  );
}

function TaxRateInput({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className={styles.constructionTaxField}>
      <Input
        aria-label={`${label} tax rate`}
        type="number"
        min="0"
        step="0.1"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <span>%</span>
    </div>
  );
}
