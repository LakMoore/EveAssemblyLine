"use client";

import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { NoPrefetchLink } from "@/components/NoPrefetchLink";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import EveAuthorizationWarning from "@/components/EveAuthorizationWarning";
import { usePathname } from "next/navigation";
import { isSdeLanguage, sdeLanguages, type SdeLanguage } from "@/lib/reference/languages";
import { replaceEsiStock } from "@/lib/planning/stockStore";
import {
  filterClientAssetsForPlanning,
  groupClientAssetsByLocation,
  loadClientCharacterState,
  loadClientJobs,
  ownerSnapshotsNeedRefresh,
  loadClientSession,
  refreshClientSession,
  loadClientShips,
  loadClientAssets,
  mergeClientOwnerStatuses,
  type ClientAssetsResponse,
  type ClientCharacterStatus,
  type ClientCharacterState,
  type ClientCorporationSource,
  type ClientRefreshEventDetail,
} from "@/lib/client/requestCache";
import {
  endpointNeedsRefresh,
  loadLastRefreshAt,
  refreshDependentEndpoints,
  saveLastRefreshAt,
} from "@/lib/client/refreshCache";
import {
  getOwnerSnapshotETags,
  isCompleteClientOwnerSnapshotResponse,
  loadOwnerSnapshot,
  mergeOwnerSnapshot,
  saveOwnerSnapshot,
  type ClientOwnerSnapshot,
} from "@/lib/client/ownerSnapshotCache";
import { loadCompressOptions } from "@/lib/planning/reprocessingClient";
import { eveCharacterPortraitUrl } from "@/lib/eve/imageServer";
import { trackAnalyticsEvent } from "@/lib/client/analyticsConsent";
import {
  ArrowUp,
  BadgeDollarSign,
  Boxes,
  FileBox,
  ClipboardList,
  Factory,
  FlaskConical,
  Gem,
  Image as ImageIcon,
  MapPinned,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  TrendingUp,
  Rocket,
  Settings2,
  UserRoundPlus,
  UsersRound,
  Warehouse,
} from "lucide-react";
import { FaDiscord, FaGithub } from "react-icons/fa6";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import styles from "./page.module.css";
import type { PlanStockItem } from "@/lib/planning/types";
import { Avatar, AvatarBadge, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ThemeSelect } from "@/components/ThemeSelect";
import { toast } from "@/components/ui/toast";
import { Progress, ProgressLabel } from "@/components/ui/progress";
import { buildRefreshUnits, runRefreshUnits } from "@/lib/esi/refreshOrchestration";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const languageStorageKey = "assembly-line-language";
const sidebarStorageKey = "assembly-line-sidebar-collapsed";
type ActivePage =
  | "planner"
  | "welcome"
  | "public"
  | "compress"
  | "invention"
  | "appraise"
  | "orePrices"
  | "taxes"
  | "signals"
  | "assets"
  | "blueprints"
  | "jobs"
  | "ships"
  | "fittings"
  | "structures"
  | "corpHangars"
  | "settings"
  | "imagechecker"
  | "data";
type LanguageContextValue = { language: SdeLanguage; setLanguage: (language: SdeLanguage) => void };
const LanguageContext = createContext<LanguageContextValue | null>(null);
const RefreshContext = createContext<boolean>(false);
const RefreshOwnerContext = createContext<ReadonlySet<string>>(new Set());
type CharacterSummary = {
  characterId: number;
  characterName: string;
  corporationId?: number;
  hasDirectorRole: boolean;
  corporationSupportEnabled?: boolean;
};

type EsiStockResponse = {
  locations?: Array<{
    locationId: number;
    name: string;
    systemId?: number;
    systemName?: string;
    items: PlanStockItem[];
  }>;
  corporationSources?: ClientCorporationSource[];
};
type StateEndpoint = keyof Pick<
  ClientCharacterStatus,
  | "assets"
  | "skills"
  | "location"
  | "ship"
  | "clones"
  | "fittings"
  | "blueprints"
  | "jobs"
  | "orders"
>;
const stateEndpoints: StateEndpoint[] = [
  "assets",
  "skills",
  "location",
  "ship",
  "clones",
  "fittings",
  "blueprints",
  "jobs",
  "orders",
];
const corporationStateEndpoints: Array<"assets" | "jobs" | "orders"> = ["assets", "jobs", "orders"];
const freshnessEndpoints: Array<"assets" | "blueprints" | "jobs" | "orders"> = [
  "assets",
  "blueprints",
  "jobs",
  "orders",
];

function showRefreshError(details: string) {
  toast.add({
    description: details,
    type: "error",
    timeout: 0,
    actionProps: {
      children: "View details",
      onClick: () => {
        window.location.assign("/data");
      },
    },
  });
}

function showRefreshSuccess() {
  toast.add({
    description: "Refresh completed successfully.",
    type: "success",
    timeout: 5000,
  });
}

function getStateStatusErrors(statuses: ClientCharacterStatus[], characters: CharacterSummary[]) {
  const errors: string[] = [];
  const addError = (owner: string, endpoint: { status?: string; error?: string } | undefined) => {
    if (endpoint?.status !== "error") return;
    errors.push(`${owner}: ${endpoint.error ?? "ESI request failed."}`);
  };
  for (const character of statuses) {
    const characterInfo = characters.find((c) => c.characterId === character.characterId);
    const characterName = characterInfo?.characterName ?? `Character ID ${character.characterId}`;
    addError(`${characterName} assets`, character.assets);
    addError(`${characterName} skills`, character.skills);
    addError(`${characterName} location`, character.location);
    addError(`${characterName} ship`, character.ship);
    addError(`${characterName} clones`, character.clones);
    addError(`${characterName} blueprints`, character.blueprints);
    addError(`${characterName} jobs`, character.jobs);
    addError(`${characterName} orders`, character.orders);
    for (const corporation of character.corporations ?? []) {
      addError(`Corporation ${corporation.corporationId} assets`, corporation.assets);
      addError(`Corporation ${corporation.corporationId} blueprints`, corporation.blueprints);
      addError(`Corporation ${corporation.corporationId} jobs`, corporation.jobs);
      addError(`Corporation ${corporation.corporationId} orders`, corporation.orders);
      addError(`Corporation ${corporation.corporationId} structures`, corporation.structures);
    }
  }
  return [...new Set(errors)];
}

function getTrackedEndpoints(character: ClientCharacterStatus) {
  return [
    ...stateEndpoints.map((endpoint) => character[endpoint]),
    ...(character.corporations ?? []).flatMap((corporation) =>
      corporationStateEndpoints.map((endpoint) => corporation[endpoint]),
    ),
  ];
}

function getFreshnessEndpoints(
  character: ClientCharacterStatus,
  refreshedCorporationIds: ReadonlySet<number>,
) {
  return [
    ...freshnessEndpoints.map((endpoint) => character[endpoint]),
    ...(character.corporations ?? []).flatMap((corporation) =>
      refreshedCorporationIds.has(corporation.corporationId)
        ? freshnessEndpoints.map((endpoint) => corporation[endpoint])
        : [],
    ),
  ];
}

function allEndpointsFreshOrCached(
  statuses: ClientCharacterStatus[],
  characters: CharacterSummary[],
) {
  const refreshedCorporationIds = new Set(
    characters.flatMap((character) =>
      character.corporationSupportEnabled && character.corporationId !== undefined
        ? [character.corporationId]
        : [],
    ),
  );
  return (
    statuses.length > 0
    && statuses.every((character) => {
      const endpoints = getFreshnessEndpoints(character, refreshedCorporationIds);
      return (
        endpoints.length > 0
        && endpoints.every((endpoint) => {
          const expiresAt = Date.parse(endpoint?.expires ?? "");
          return (
            Boolean(endpoint?.hasBody)
            && Number.isFinite(expiresAt)
            && expiresAt > Date.now()
            && (endpoint?.status === "fresh" || endpoint?.status === "cached")
          );
        })
      );
    })
  );
}

function hasEndpointErrors(statuses: ClientCharacterStatus[]) {
  return statuses.some((character) =>
    getTrackedEndpoints(character).some((endpoint) => endpoint?.status === "error"),
  );
}

function characterNeedsReauthorization(status: ClientCharacterStatus | undefined) {
  return [
    ...(status ? stateEndpoints.map((endpoint) => status[endpoint]) : []),
    ...(status?.corporations ?? []).flatMap((corporation) => [
      corporation.assets,
      corporation.jobs,
      corporation.orders,
    ]),
  ].some((endpoint) => endpoint?.reauthorizeRequired === true);
}

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [localLanguage, setLocalLanguage] = useState<SdeLanguage>(() => {
    if (typeof window === "undefined") return "en";
    const savedLanguage = window.localStorage.getItem(languageStorageKey);
    return isSdeLanguage(savedLanguage) ? savedLanguage : "en";
  });
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(true);
  const [isSidebarReady, setIsSidebarReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [, setSnapshotScope] = useState<string>();
  const [isRefreshingData, setIsRefreshingData] = useState(false);
  const [refreshingOwnerKeys, setRefreshingOwnerKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [refreshProgress, setRefreshProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [isMobileMetaExpanded, setIsMobileMetaExpanded] = useState(false);
  const [isMobileMetaCollapsing, setIsMobileMetaCollapsing] = useState(false);
  const [stateStatuses, setStateStatuses] = useState<ClientCharacterStatus[]>([]);
  const [hasLoadedStateStatuses, setHasLoadedStateStatuses] = useState(false);
  const [showSidebarScrollTop, setShowSidebarScrollTop] = useState(false);
  const [statusCheckAt, setStatusCheckAt] = useState(() => Date.now());
  const isRefreshingDataRef = useRef(false);
  const authChangeRefreshRequested = useRef(false);
  const mobileMetaCollapseTimer = useRef<number | null>(null);
  const mobileMetaCollapseAnimationTimer = useRef<number | null>(null);
  const pilotListSentinelRef = useRef<HTMLSpanElement | null>(null);
  const shownStateErrorsRef = useRef(new Set<string>());
  const language = localLanguage;
  const activePage: ActivePage =
    pathname === "/fittings"
      ? "fittings"
      : pathname === "/" || pathname === "/welcome"
        ? "welcome"
        : pathname === "/planner"
          ? "planner"
          : pathname === "/compress"
            ? "compress"
            : pathname === "/invention"
              ? "invention"
              : pathname === "/appraise"
                ? "appraise"
                : pathname === "/taxes"
                  ? "taxes"
                  : pathname === "/ore-prices"
                    ? "orePrices"
                    : pathname === "/signals"
                      ? "signals"
                      : pathname === "/assets"
                        ? "assets"
                        : pathname === "/blueprints"
                          ? "blueprints"
                          : pathname === "/jobs"
                            ? "jobs"
                            : pathname === "/ships"
                              ? "ships"
                              : pathname === "/structures"
                                ? "structures"
                                : pathname === "/corp-hangars"
                                  ? "corpHangars"
                                  : pathname === "/settings"
                                    ? "settings"
                                    : pathname === "/imagechecker"
                                      ? "imagechecker"
                                      : pathname === "/data"
                                        ? "data"
                                        : [
                                              "/guides",
                                              "/about",
                                              "/contact",
                                              "/privacy",
                                              "/terms",
                                              "/cookies",
                                            ].includes(pathname)
                                          ? "public"
                                          : "planner";
  const isRefreshCurrent =
    authenticated
    && characters.length > 0
    && hasLoadedStateStatuses
    && statusCheckAt > 0
    && allEndpointsFreshOrCached(stateStatuses, characters);
  const hasStateErrors =
    authenticated
    && characters.length > 0
    && hasLoadedStateStatuses
    && hasEndpointErrors(stateStatuses);

  useEffect(() => {
    const pilotListSentinel = pilotListSentinelRef.current;
    if (!pilotListSentinel) return;
    const observer = new IntersectionObserver(([entry]) => {
      const sentinelIsAboveViewport = entry.rootBounds
        ? entry.boundingClientRect.bottom < entry.rootBounds.top
        : false;
      setShowSidebarScrollTop(sentinelIsAboveViewport);
    });
    const handleScroll = () => {
      if (window.scrollY === 0) setShowSidebarScrollTop(false);
    };
    observer.observe(pilotListSentinel);
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", handleScroll);
    };
  }, [characters.length]);

  function scrollSidebarToTop() {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  useEffect(() => {
    loadClientSession()
      .then(
        (data: {
          authenticated?: boolean;
          snapshotScope?: string;
          characters?: CharacterSummary[];
        }) => {
          setAuthenticated(Boolean(data.authenticated));
          setSnapshotScope(data.snapshotScope);
          setCharacters(data.characters ?? []);
        },
      )
      .catch(() => {
        setAuthenticated(false);
        setSnapshotScope(undefined);
        setCharacters([]);
      });
    const handleCorporationSettingsChanged = () => {
      void refreshClientSession()
        .then(
          (data: {
            authenticated?: boolean;
            snapshotScope?: string;
            characters?: CharacterSummary[];
          }) => {
            setAuthenticated(Boolean(data.authenticated));
            setSnapshotScope(data.snapshotScope);
            setCharacters(data.characters ?? []);
          },
        )
        .catch(() => undefined);
    };
    window.addEventListener(
      "assembly-line-corporation-settings-changed",
      handleCorporationSettingsChanged,
    );
    return () => {
      window.removeEventListener(
        "assembly-line-corporation-settings-changed",
        handleCorporationSettingsChanged,
      );
    };
  }, []);

  useEffect(() => {
    if (!authenticated || characters.length === 0) {
      return;
    }
    let cancelled = false;
    const loadStatuses = (state?: ClientCharacterState) => {
      void (state ? Promise.resolve(state) : loadClientCharacterState())
        .then((data) => {
          if (cancelled) return;
          const nextStatuses = data.characters ?? [];
          setStateStatuses(nextStatuses);
          const currentErrors = new Set(getStateStatusErrors(nextStatuses, characters));
          const newErrors = [...currentErrors]
            .filter((error) => !shownStateErrorsRef.current.has(error))
            .slice(0, 3);
          for (const error of currentErrors) shownStateErrorsRef.current.add(error);
          for (const error of newErrors) {
            showRefreshError(error);
          }
          for (const error of shownStateErrorsRef.current) {
            if (!currentErrors.has(error)) shownStateErrorsRef.current.delete(error);
          }
          setHasLoadedStateStatuses(true);
          setStatusCheckAt(Date.now());
        })
        .catch(() => {
          if (!cancelled) setHasLoadedStateStatuses(false);
        });
    };
    loadStatuses();
    const handleRefresh = (event: Event) => {
      if (activePage === "imagechecker" || activePage === "data") return;
      const detail = (event as CustomEvent<ClientRefreshEventDetail>).detail;
      loadStatuses(detail.state);
    };
    const statusTimer = window.setInterval(
      () => {
        setStatusCheckAt(Date.now());
      },
      5_000,
    );
    window.addEventListener("assembly-line-esi-refreshed", handleRefresh);
    return () => {
      cancelled = true;
      window.clearInterval(statusTimer);
      window.removeEventListener("assembly-line-esi-refreshed", handleRefresh);
    };
  }, [activePage, authenticated, characters]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 900px)");
    let readyFrame = 0;
    const handleViewportChange = () => {
      if (mediaQuery.matches) {
        setIsSidebarCollapsed(true);
      }
      else {
        const savedState = window.localStorage.getItem(sidebarStorageKey);
        setIsSidebarCollapsed(savedState === "true");
      }
      setIsSidebarReady(false);
      window.cancelAnimationFrame(readyFrame);
      readyFrame = window.requestAnimationFrame(() => {
        setIsSidebarReady(true);
      });
    };
    mediaQuery.addEventListener("change", handleViewportChange);
    handleViewportChange();
    return () => {
      mediaQuery.removeEventListener("change", handleViewportChange);
      window.cancelAnimationFrame(readyFrame);
    };
  }, []);

  function changeLanguage(nextLanguage: string) {
    if (!isSdeLanguage(nextLanguage)) return;
    setLocalLanguage(nextLanguage);
    window.localStorage.setItem(languageStorageKey, nextLanguage);
  }

  function closeSidebarOnNavigation() {
    if (window.matchMedia("(max-width: 900px)").matches) {
      setIsSidebarCollapsed(true);
    }
  }

  const refreshData = useCallback(
    async (
      trigger: "manual" | "auth_return" = "manual",
      authRefresh?: { characterId: number; corporationId?: number },
    ) => {
      if (isRefreshingDataRef.current || !authenticated) return false;
      isRefreshingDataRef.current = true;
      setIsRefreshingData(true);
      window.dispatchEvent(new CustomEvent("assembly-line-esi-refresh-started"));
      let assetLocations: EsiStockResponse["locations"] | undefined;
      let corporationSources: ClientCorporationSource[] | undefined;
      let assetsResponse: ClientAssetsResponse | undefined;
      let stateResponse: ClientCharacterState | undefined;
      const ownerSnapshots: ClientOwnerSnapshot[] = [];
      let refreshSucceeded = false;
      try {
        const session = await refreshClientSession();
        const refreshCharacters = session.characters ?? [];
        const refreshSnapshotScope = session.snapshotScope;
        setAuthenticated(Boolean(session.authenticated));
        setSnapshotScope(refreshSnapshotScope);
        setCharacters(refreshCharacters);
        if (!session.authenticated || !refreshSnapshotScope || refreshCharacters.length === 0) {
          return false;
        }
        const allUnits = buildRefreshUnits(
          refreshCharacters.map((character) => ({
            characterId: character.characterId,
            corporationId: character.corporationId,
            hasDirectorRole: character.hasDirectorRole,
            corporationSupportEnabled: character.corporationSupportEnabled,
          })),
        );
        const units = authRefresh
          ? allUnits.filter(
              (unit) =>
                (unit.kind === "character" && unit.ownerId === authRefresh.characterId)
                || (unit.kind === "corporation" && unit.ownerId === authRefresh.corporationId),
            )
          : allUnits;
        setRefreshProgress({ completed: 0, total: units.length });
        const refreshBatchId = window.crypto.randomUUID();
        const results = await runRefreshUnits(
          units,
          async (unit) => {
            setRefreshingOwnerKeys((current) => new Set(current).add(unit.key));
            const owner = { kind: unit.kind, id: unit.ownerId } as const;
            const cachedSnapshot = refreshSnapshotScope
              ? await loadOwnerSnapshot(owner, refreshSnapshotScope)
              : null;
            const response = await fetch(
              `/api/state/refresh/${unit.kind}/${unit.ownerId}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  refreshBatchId,
                  eTags: cachedSnapshot ? getOwnerSnapshotETags(cachedSnapshot.snapshot) : {},
                }),
              },
            );
            const data = (await response.json()) as {
              success?: boolean;
              rateLimitedUntil?: string | null;
              error?: string;
              errors?: string[];
              ownerSnapshot?: unknown;
            };
            if (!response.ok || data.success !== true) {
              throw new Error(
                data.errors?.[0]
                  ?? data.error
                  ?? (data.rateLimitedUntil
                    ? `Refresh is rate limited until ${new Date(data.rateLimitedUntil).toLocaleString()}.`
                    : "Could not refresh ESI data."),
              );
            }
            if (data.ownerSnapshot && refreshSnapshotScope) {
              if (!isCompleteClientOwnerSnapshotResponse(data.ownerSnapshot)) {
                throw new Error("Refresh returned an invalid owner snapshot.");
              }
              if (
                data.ownerSnapshot.owner.kind !== owner.kind
                || data.ownerSnapshot.owner.id !== owner.id
              ) {
                throw new Error("Refresh returned an owner snapshot for the wrong owner.");
              }
              const mergedSnapshot = mergeOwnerSnapshot(
                cachedSnapshot?.snapshot ?? null,
                data.ownerSnapshot,
              );
              await saveOwnerSnapshot(mergedSnapshot, refreshSnapshotScope);
              ownerSnapshots.push(mergedSnapshot);
            }
          },
          {
            concurrency: 5,
            onSettled: (result) => {
              setRefreshingOwnerKeys((current) => {
                const next = new Set(current);
                next.delete(result.unit.key);
                return next;
              });
              setRefreshProgress((current) =>
                current
                  ? { ...current, completed: Math.min(current.total, current.completed + 1) }
                  : current,
              );
              void loadClientCharacterState()
                .then((state) => {
                  setStateStatuses((current) =>
                    mergeClientOwnerStatuses(
                      current,
                      state.characters ?? [],
                      {
                        kind: result.unit.kind,
                        id: result.unit.ownerId,
                      },
                    ),
                  );
                  window.dispatchEvent(
                    new CustomEvent(
                      "assembly-line-esi-owner-refresh-settled",
                      {
                        detail: { owner: result.unit, state },
                      },
                    ),
                  );
                })
                .catch(() => {
                  window.dispatchEvent(
                    new CustomEvent(
                      "assembly-line-esi-owner-refresh-settled",
                      {
                        detail: { owner: result.unit },
                      },
                    ),
                  );
                });
            },
          },
        );
        refreshSucceeded = results.every((result) => result.success);
        if (!refreshSucceeded) {
          const failure = results.find((result) => !result.success)?.error;
          showRefreshError(
            failure instanceof Error ? failure.message : "Could not refresh ESI data.",
          );
        }
        const refreshedAt = new Date().toISOString();
        const requiredEndpoints = new Set<string>(refreshDependentEndpoints[activePage]);
        let jobsResponse;
        let shipsResponse;
        const [loadedJobs, loadedShips, loadedAssets, loadedState] = await Promise.all([
          requiredEndpoints.has("owner-jobs")
            ? loadClientJobs(true).catch(() => undefined)
            : Promise.resolve(undefined),
          requiredEndpoints.has("owner-ships")
            ? loadClientShips(true).catch(() => undefined)
            : Promise.resolve(undefined),
          requiredEndpoints.has("owner-assets")
            ? loadClientAssets(language, true).catch(() => undefined)
            : Promise.resolve(undefined),
          loadClientCharacterState().catch(() => undefined),
          requiredEndpoints.has("compress/options")
            ? loadCompressOptions(language, true).catch(() => undefined)
            : Promise.resolve(undefined),
        ]);
        jobsResponse = loadedJobs;
        shipsResponse = loadedShips;
        stateResponse = loadedState;
        if (loadedAssets) {
          assetsResponse = loadedAssets;
          corporationSources = loadedAssets.corporationSources;
          assetLocations = groupClientAssetsByLocation(filterClientAssetsForPlanning(loadedAssets));
          await replaceEsiStock(
            assetLocations.map((location) => ({
              systemId: location.systemId ?? 0,
              systemName: location.systemName ?? "Unknown system",
              structureId: String(location.locationId),
              structureName: location.name,
              source: "esi" as const,
              items: location.items,
            })),
          );
        }
        if (refreshSucceeded) await saveLastRefreshAt(refreshedAt);
        window.dispatchEvent(
          new CustomEvent(
            "assembly-line-esi-refreshed",
            {
              detail: {
                refreshedAt,
                rateLimitedUntil: null,
                state: stateResponse,
                assets: assetsResponse,
                assetsLanguage: language,
                assetLocations,
                corporationSources,
                ships: shipsResponse ?? null,
                jobs: jobsResponse ?? null,
                ownerSnapshots,
              },
            },
          ),
        );
        if (refreshSucceeded) showRefreshSuccess();
        return refreshSucceeded;
      }
      catch (error) {
        showRefreshError(error instanceof Error ? error.message : "Could not refresh ESI data.");
        return false;
      }
      finally {
        trackAnalyticsEvent(
          "refresh",
          {
            outcome: refreshSucceeded ? "success" : "failure",
            trigger,
          },
        );
        isRefreshingDataRef.current = false;
        setIsRefreshingData(false);
        setRefreshingOwnerKeys(new Set());
        setRefreshProgress(null);
        window.dispatchEvent(
          new CustomEvent(
            "assembly-line-esi-refresh-finished",
            {
              detail: { success: refreshSucceeded },
            },
          ),
        );
      }
    },
    [activePage, authenticated, language],
  );

  useEffect(() => {
    if (!authenticated || characters.length === 0 || activePage === "imagechecker") return;
    const page = activePage;
    const endpoints = refreshDependentEndpoints[page];
    if (endpoints.length === 0) return;
    let cancelled = false;
    void loadLastRefreshAt()
      .then(async (refreshAt) => {
        if (cancelled || !refreshAt) return;
        const stale = await Promise.all(
          endpoints.map(async (endpoint) => ({
            endpoint,
            stale: endpoint.startsWith("owner-")
              ? await ownerSnapshotsNeedRefresh(refreshAt)
              : await endpointNeedsRefresh(endpoint, refreshAt),
          })),
        );
        const staleEndpoints = new Set(
          stale.filter((entry) => entry.stale).map((entry) => entry.endpoint),
        );
        const [loadedAssets] = await Promise.all([
          staleEndpoints.has("owner-assets") ? loadClientAssets(language, true) : Promise.resolve(),
          staleEndpoints.has("owner-jobs") ? loadClientJobs(true) : Promise.resolve(),
          staleEndpoints.has("owner-ships") ? loadClientShips(true) : Promise.resolve(),
          staleEndpoints.has("compress/options")
            ? loadCompressOptions(language, true)
            : Promise.resolve(),
        ]);
        if (loadedAssets) {
          window.dispatchEvent(
            new CustomEvent(
              "assembly-line-esi-refreshed",
              {
                detail: {
                  refreshedAt: new Date().toISOString(),
                  assets: loadedAssets,
                  assetsLanguage: language,
                  corporationSources: loadedAssets.corporationSources,
                },
              },
            ),
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activePage, authenticated, characters.length, language]);

  const scheduleMobileMetaCollapse = useCallback(() => {
    if (mobileMetaCollapseTimer.current !== null) {
      window.clearTimeout(mobileMetaCollapseTimer.current);
    }
    if (mobileMetaCollapseAnimationTimer.current !== null) {
      window.clearTimeout(mobileMetaCollapseAnimationTimer.current);
    }
    mobileMetaCollapseTimer.current = window.setTimeout(
      () => {
        setIsMobileMetaCollapsing(true);
        mobileMetaCollapseTimer.current = null;
        mobileMetaCollapseAnimationTimer.current = window.setTimeout(
          () => {
            setIsMobileMetaExpanded(false);
            setIsMobileMetaCollapsing(false);
            mobileMetaCollapseAnimationTimer.current = null;
          },
          220,
        );
      },
      900,
    );
  }, []);

  const handleMobileMetaAction = useCallback(async () => {
    setIsMobileMetaExpanded(true);
    setIsMobileMetaCollapsing(false);
    if (authenticated) {
      await refreshData("manual");
    }
    scheduleMobileMetaCollapse();
  }, [authenticated, refreshData, scheduleMobileMetaCollapse]);

  useEffect(
    () => () => {
      if (mobileMetaCollapseTimer.current !== null) {
        window.clearTimeout(mobileMetaCollapseTimer.current);
      }
      if (mobileMetaCollapseAnimationTimer.current !== null) {
        window.clearTimeout(mobileMetaCollapseAnimationTimer.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!authenticated || characters.length === 0 || authChangeRefreshRequested.current) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("refresh") !== "1") return;
    const characterId = Number(url.searchParams.get("refreshCharacter"));
    const corporationId = Number(url.searchParams.get("refreshCorporation"));
    const authRefresh =
      Number.isSafeInteger(characterId) && characterId > 0
        ? {
            characterId,
            ...(Number.isSafeInteger(corporationId) && corporationId > 0 ? { corporationId } : {}),
          }
        : undefined;
    authChangeRefreshRequested.current = true;
    url.searchParams.delete("refresh");
    url.searchParams.delete("refreshCharacter");
    url.searchParams.delete("refreshCorporation");
    window.history.replaceState({}, "", url);
    window.setTimeout(() => void refreshData("auth_return", authRefresh), 0);
  }, [authenticated, characters.length, refreshData]);

  return (
    <LanguageContext.Provider
      value={{
        language,
        setLanguage: (nextLanguage) => {
          changeLanguage(nextLanguage);
        },
      }}
    >
      <RefreshContext.Provider value={isRefreshingData}>
        <RefreshOwnerContext.Provider value={refreshingOwnerKeys}>
          <main className={styles.shell}>
            <header className={styles.topbar}>
              <NoPrefetchLink className={styles.brand} href="/">
                <span className={styles.brandMark}>E</span>
                <span>
                  Eve <span className={styles.brandAccent}>AssemblyLine</span>
                </span>
              </NoPrefetchLink>
              <div className={styles.topbarActions}>
                <div
                  className={`${styles.topMeta} ${isMobileMetaExpanded || isMobileMetaCollapsing ? styles.topMetaExpanded : ""} ${isMobileMetaCollapsing ? styles.topMetaCollapsing : ""}`}
                >
                  <Label className={styles.themeControl}>
                    <span>THEME</span>
                    <ThemeSelect className="w-36" />
                  </Label>
                  <Label className={styles.languageControl}>
                    <span>LANGUAGE</span>
                    <Select
                      aria-label="Language"
                      value={language}
                      onValueChange={(value) => {
                        if (value && isSdeLanguage(value)) changeLanguage(value);
                      }}
                      items={sdeLanguages.map(({ code, label }) => ({ value: code, label }))}
                    >
                      <SelectTrigger className={styles.languageSelectFull} size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectGroup>
                          {sdeLanguages.map(({ code, label }) => (
                            <SelectItem key={code} value={code}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Select
                      aria-label="Language"
                      value={language}
                      onValueChange={(value) => {
                        if (value && isSdeLanguage(value)) changeLanguage(value);
                      }}
                      items={sdeLanguages.map(({ code }) => ({
                        value: code,
                        label: code.toUpperCase(),
                      }))}
                    >
                      <SelectTrigger className={styles.languageSelectCompact} size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {sdeLanguages.map(({ code }) => (
                            <SelectItem key={code} value={code}>
                              {code.toUpperCase()}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Label>
                  {authenticated ? (
                    <span
                      className={styles.esiStatus}
                      aria-label="ESI connected"
                      title="ESI connected"
                    >
                      <span className={`${styles.onlineDot} ${styles.onlineDotCompact}`} />
                      <span className={styles.esiStatusLabel}>ESI CONNECTED</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={styles.esiStatus}
                      onClick={() => void handleMobileMetaAction()}
                      aria-label="ESI not connected"
                      title="ESI not connected"
                    >
                      <span className={`${styles.onlineDot} ${styles.offlineDot}`} />
                      <span className={styles.esiStatusLabel}>NOT CONNECTED</span>
                    </button>
                  )}
                  {authenticated && (
                    <button
                      type="button"
                      className={`${styles.refresh} ${isRefreshCurrent ? styles.refreshCurrent : ""}`}
                      onClick={() => void handleMobileMetaAction()}
                      disabled={isRefreshingData}
                      aria-label={isRefreshCurrent ? "Up to date" : "Refresh data"}
                      title={
                        hasStateErrors
                          ? "Refresh data; one or more endpoints failed"
                          : isRefreshCurrent
                            ? "Up to date"
                            : "Refresh data"
                      }
                    >
                      {hasStateErrors ? (
                        <span className={styles.refreshIconError} aria-hidden="true">
                          !
                        </span>
                      ) : !isRefreshCurrent ? (
                        <span className={styles.refreshIconWarning} aria-hidden="true">
                          ↻
                        </span>
                      ) : (
                        <span className={styles.refreshStatusDot} aria-hidden="true" />
                      )}
                      <span>
                        {isRefreshingData
                          ? "Refreshing..."
                          : isRefreshCurrent
                            ? "Up to Date"
                            : "Refresh Data"}
                      </span>
                    </button>
                  )}
                </div>
              </div>
              {isRefreshingData && refreshProgress && (
                <Progress
                  value={Math.round((refreshProgress.completed / refreshProgress.total) * 100)}
                  className={styles.refreshProgress}
                  aria-label="Refreshing ESI data"
                >
                  <ProgressLabel className="sr-only">Refreshing ESI data</ProgressLabel>
                </Progress>
              )}
            </header>
            <div
              className={`${styles.layout} ${isSidebarCollapsed ? styles.layoutCollapsed : ""} ${!isSidebarReady ? styles.sidebarInitialising : ""}`}
            >
              <aside className={styles.sidebar}>
                <button
                  type="button"
                  className={styles.sidebarToggle}
                  aria-label={isSidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
                  onClick={() => {
                    setIsSidebarCollapsed((collapsed) => {
                      const nextState = !collapsed;
                      if (window.matchMedia("(min-width: 901px)").matches) {
                        window.localStorage.setItem(sidebarStorageKey, String(nextState));
                      }
                      return nextState;
                    });
                  }}
                >
                  {isSidebarCollapsed ? (
                    <PanelLeftOpen size={16} strokeWidth={1.8} aria-hidden="true" />
                  ) : (
                    <PanelLeftClose size={16} strokeWidth={1.8} aria-hidden="true" />
                  )}
                </button>
                {showSidebarScrollTop && (
                  <button
                    type="button"
                    className={styles.sidebarScrollTop}
                    aria-label="Scroll to top"
                    title="Scroll to top"
                    onClick={scrollSidebarToTop}
                  >
                    <ArrowUp size={16} strokeWidth={1.8} aria-hidden="true" />
                  </button>
                )}
                <div className={`${styles.sectionLabel} ${styles.firstSectionLabel}`}>TOOLS</div>
                <NoPrefetchLink
                  className={`${styles.navItem} ${activePage === "planner" ? styles.navActive : ""}`}
                  href="/planner"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <ClipboardList size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Production planner</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "compress" ? styles.navActive : ""}`}
                  href="/compress"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <Minimize2 size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Compress</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "appraise" ? styles.navActive : ""}`}
                  href="/appraise"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <BadgeDollarSign size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Appraise</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "invention" ? styles.navActive : ""}`}
                  href="/invention"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <FlaskConical size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Invention</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "signals" ? styles.navActive : ""}`}
                  href="/signals"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <TrendingUp size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Signals</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={cn(styles.navItem, activePage === "taxes" && styles.navActive)}
                  href="/taxes"
                  onClick={closeSidebarOnNavigation}
                  aria-current={activePage === "taxes" ? "page" : undefined}
                >
                  <span>
                    <Receipt size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Taxes</span>
                </NoPrefetchLink>
                <div className={styles.sectionLabel}>INFORMATION</div>
                <NoPrefetchLink
                  prefetch={false}
                  className={cn(styles.navItem, activePage === "blueprints" && styles.navActive)}
                  href="/blueprints"
                  onClick={closeSidebarOnNavigation}
                  aria-current={activePage === "blueprints" ? "page" : undefined}
                >
                  <span>
                    <FileBox size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Blueprints</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "fittings" ? styles.navActive : ""}`}
                  href="/fittings"
                  onClick={closeSidebarOnNavigation}
                  aria-current={activePage === "fittings" ? "page" : undefined}
                >
                  <span>
                    <Rocket size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Fittings</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "orePrices" ? styles.navActive : ""}`}
                  href="/ore-prices"
                  onClick={closeSidebarOnNavigation}
                  aria-current={activePage === "orePrices" ? "page" : undefined}
                >
                  <span>
                    <Gem size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Ore prices</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "assets" ? styles.navActive : ""}`}
                  href="/assets"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <Boxes size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Assets</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "jobs" ? styles.navActive : ""}`}
                  href="/jobs"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <Factory size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Jobs</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "ships" ? styles.navActive : ""}`}
                  href="/ships"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <Rocket size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Ships</span>
                </NoPrefetchLink>
                <div className={styles.sectionLabel}>CONFIGURATION</div>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "structures" ? styles.navActive : ""}`}
                  href="/structures"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <MapPinned size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Structures</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "corpHangars" ? styles.navActive : ""}`}
                  href="/corp-hangars"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <Warehouse size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Corp Hangers</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "settings" ? styles.navActive : ""}`}
                  href="/settings"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <Settings2 size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Settings</span>
                </NoPrefetchLink>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "data" ? styles.navActive : ""}`}
                  href="/data"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <UsersRound size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Data</span>
                  <b>{characters.length}</b>
                </NoPrefetchLink>
                <div className={styles.sectionLabel}>UTILITY</div>
                <NoPrefetchLink
                  prefetch={false}
                  className={`${styles.navItem} ${activePage === "imagechecker" ? styles.navActive : ""}`}
                  href="/imagechecker"
                  onClick={closeSidebarOnNavigation}
                >
                  <span>
                    <ImageIcon size={17} strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  <span className={styles.navText}>Image checker</span>
                </NoPrefetchLink>
                <div className={styles.sidebarBottom}>
                  <div className={styles.sectionLabel}>CONNECTED PILOTS</div>
                  <div className={styles.pilotList}>
                    {characters.map((character) => {
                      const isNotAuthenticated = characterNeedsReauthorization(
                        stateStatuses.find(
                          (status) => status.characterId === character.characterId,
                        ),
                      );
                      return (
                        <div className={styles.pilot} key={character.characterId}>
                          <Avatar>
                            <AvatarImage
                              src={eveCharacterPortraitUrl(character.characterId, 64)}
                              alt={character.characterName}
                            />
                            <AvatarFallback>
                              {character.characterName
                                .split(" ")
                                .filter((n) => n)
                                .map((n) => n[0])
                                .join("")
                                .toLocaleUpperCase()}
                            </AvatarFallback>
                            <AvatarBadge
                              className={isNotAuthenticated ? styles.pilotNotOk : styles.pilotOk}
                              aria-label={
                                isNotAuthenticated ? "Authorization required" : "Authorized"
                              }
                            />
                          </Avatar>
                          <span className={styles.navText}>
                            <strong>{character.characterName}</strong>
                            <small>
                              {character.hasDirectorRole ? "Director access" : "Character access"}
                            </small>
                          </span>
                        </div>
                      );
                    })}
                    {characters.length === 0 && (
                      <Empty className={styles.pilotEmpty}>
                        <EmptyDescription>No connected pilots</EmptyDescription>
                      </Empty>
                    )}
                    <span
                      className={styles.sidebarSentinel}
                      ref={pilotListSentinelRef}
                      aria-hidden="true"
                    />
                  </div>
                  <div className={styles.sidebarCommunity}>
                    <div className={styles.sectionLabel}>COMMUNITY</div>
                    <a
                      className={styles.navItem}
                      href="https://github.com/LakMoore/EveAssemblyLine"
                      target="_blank"
                      rel="noreferrer"
                    >
                      <span>
                        <FaGithub size={17} aria-hidden="true" />
                      </span>
                      <span className={styles.navText}>GitHub</span>
                    </a>
                    <a
                      className={styles.navItem}
                      href="https://discord.gg/VdGZWzXahh"
                      target="_blank"
                      rel="noreferrer"
                    >
                      <span>
                        <FaDiscord size={17} aria-hidden="true" />
                      </span>
                      <span className={styles.navText}>Discord</span>
                    </a>
                  </div>
                  <div className={styles.sidebarFooter}>
                    <span
                      className={`${styles.sidebarCount} ${styles.navText}`}
                      aria-label={`${characters.length} connected characters`}
                      data-tooltip={`${characters.length} connected character${characters.length === 1 ? "" : "s"}`}
                      tabIndex={0}
                    >
                      {characters.length}
                    </span>
                    <EveAuthorizationWarning href="/api/auth/eve/start">
                      <Button
                        type="button"
                        variant="ghost"
                        className={`${styles.addButton} ${styles.navText} ${!authenticated ? styles.addButtonDisconnected : ""}`}
                        onClick={() => {
                          trackAnalyticsEvent(
                            "add_character",
                            {
                              source: "sidebar",
                            },
                          );
                        }}
                      >
                        <UserRoundPlus
                          data-icon="inline-start"
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                        <span>Add character</span>
                      </Button>
                    </EveAuthorizationWarning>
                  </div>
                </div>
              </aside>
              <section className={styles.content}>{children}</section>
              <footer className={styles.siteFooter}>
                <div className={styles.siteFooterInner}>
                  <span>Independent industry planning for EVE Online.</span>
                  <nav className={styles.siteFooterLinks} aria-label="Site information">
                    <NoPrefetchLink href="/guides">Guides</NoPrefetchLink>
                    <NoPrefetchLink href="/about">About</NoPrefetchLink>
                    <NoPrefetchLink href="/contact">Contact</NoPrefetchLink>
                    <NoPrefetchLink href="/privacy">Privacy</NoPrefetchLink>
                    <NoPrefetchLink href="/terms">Terms</NoPrefetchLink>
                    <NoPrefetchLink href="/cookies">Cookies</NoPrefetchLink>
                  </nav>
                </div>
              </footer>
            </div>
          </main>
        </RefreshOwnerContext.Provider>
      </RefreshContext.Provider>
    </LanguageContext.Provider>
  );
}

export { languageStorageKey };

export function useAppLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("useAppLanguage must be used inside AppShell");
  return context;
}

export function useAppRefreshStatus() {
  return useContext(RefreshContext);
}

export function useAppRefreshingOwners() {
  return useContext(RefreshOwnerContext);
}
