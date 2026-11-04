import {
  emptyActivitiesRequest,
  emptyFacilitySettings,
  facilitySettingsKey,
  facilitySettingsName,
  normalizeFacilitySettings,
  supportsReactionSettings,
  type Facility,
  type FacilityResponse,
  type FacilitySettingsPayload,
} from "./facilities";
import type { KnownStructure } from "./preferences";
import type { SdeLanguage } from "@/lib/reference/languages";
import { loadClientSession, invalidateClientAssetRequests } from "@/lib/client/requestCache";
import { facilitiesCache, facilityResponseSchema } from "@/lib/client/facilitiesCache";

const localStorageKey = "assembly-line-facilities";

export function loadCachedFacilities(): FacilitySettingsPayload {
  if (typeof window === "undefined") return emptyFacilitySettings;
  try {
    const stored = window.localStorage.getItem(localStorageKey);
    return stored ? normalizeFacilitySettings(JSON.parse(stored)) : emptyFacilitySettings;
  }
  catch {
    return emptyFacilitySettings;
  }
}

function cacheFacilities(payload: FacilitySettingsPayload) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(localStorageKey, JSON.stringify(payload));
  }
  catch {}
}

export async function fetchFacilities(): Promise<Facility[]> {
  try {
    if (!(await loadClientSession()).authenticated) return [];
    return (await fetchFacilityResponse())?.facilities ?? [];
  }
  catch {
    return [];
  }
}

export async function fetchFacilityResponse(
  reload = false,
  language: SdeLanguage = "en",
): Promise<FacilityResponse | null> {
  try {
    const session = await loadClientSession();
    if (!session.authenticated || !session.snapshotScope || !session.collectionId) return null;
    return await facilitiesCache.load(
      { snapshotScope: session.snapshotScope, collectionId: session.collectionId },
      language,
      reload,
    );
  }
  catch {
    return null;
  }
}

export function facilitySettingsFromStructures(
  structures: KnownStructure[],
): FacilitySettingsPayload {
  const payload: FacilitySettingsPayload = {
    lastModified: new Date().toISOString(),
    facilities: {},
  };
  for (const structure of structures) {
    const rigTypeIds = structure.rigTypeIds;
    if (!structure.systemId || rigTypeIds.length === 0) continue;
    const name = facilitySettingsName(structure.systemName, structure.name);
    const reactionsAllowed = supportsReactionSettings(structure.typeId, structure.securityStatus);
    const jobTypes = structure.jobTypes ?? {};
    payload.facilities[facilitySettingsKey(structure.systemId, name)] = {
      locationId: structure.esiStructureId,
      systemId: structure.systemId,
      name,
      typeId: structure.typeId,
      rigTypeIds,
      activities: {
        ...emptyActivitiesRequest,
        reprocessing: {
          available: structure.allowReprocessing !== false,
          taxRate: jobTypes.reprocessing ?? 0,
        },
        manufacturing: {
          available: structure.allowStandardBuilds !== false,
          standard: {
            available: structure.allowStandardBuilds !== false,
            taxRate: jobTypes.standard ?? 0,
          },
          capital: {
            available: structure.allowCapitalBuilds === true,
            taxRate: jobTypes.capital ?? 0,
          },
          supercapital: {
            available: structure.allowSupercapitalBuilds === true,
            taxRate: jobTypes.supercapital ?? 0,
          },
        },
        reactions: {
          available: reactionsAllowed && structure.allowReactionBuilds !== false,
          biochemical: {
            available:
              reactionsAllowed
              && (structure.allowBiochemicalReactions ?? structure.allowReactionBuilds !== false),
            taxRate: jobTypes.biochemical ?? 0,
          },
          composite: {
            available:
              reactionsAllowed
              && (structure.allowCompositeReactions ?? structure.allowReactionBuilds !== false),
            taxRate: jobTypes.composite ?? 0,
          },
          hybrid: {
            available:
              reactionsAllowed
              && (structure.allowHybridReactions ?? structure.allowReactionBuilds !== false),
            taxRate: jobTypes.hybrid ?? 0,
          },
        },
        meResearch: {
          available: structure.allowResearch !== false,
          taxRate: jobTypes.research ?? 0,
        },
        teResearch: {
          available: structure.allowResearch !== false,
          taxRate: jobTypes.research ?? 0,
        },
        invention: {
          available: structure.allowInvention !== false,
          taxRate: jobTypes.invention ?? 0,
        },
        copying: { available: structure.allowResearch !== false, taxRate: jobTypes.research ?? 0 },
      },
      ...(structure.settingsLastModified === undefined
        ? {}
        : { settingsLastModified: structure.settingsLastModified }),
    };
  }
  return payload;
}

export async function publishFacilities(
  payload: FacilitySettingsPayload,
  language: SdeLanguage = "en",
): Promise<FacilitySettingsPayload> {
  cacheFacilities(payload);
  try {
    const session = await loadClientSession();
    if (!session.authenticated || !session.snapshotScope || !session.collectionId) return payload;
    const response = await fetch(
      `/api/facilities?language=${language}`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-facility-collection": session.collectionId,
        },
        body: JSON.stringify(payload),
      },
    );
    if (!response.ok) throw new Error("Could not save facility settings. Try again.");
    try {
      const responseBody = facilityResponseSchema.safeParse(await response.json());
      if (!responseBody.success) throw new Error("The server returned invalid facilities.");
      await facilitiesCache.publish(
        { snapshotScope: session.snapshotScope, collectionId: session.collectionId },
        language,
        responseBody.data,
      );
    }
    catch {
      await facilitiesCache
        .discard({ snapshotScope: session.snapshotScope, collectionId: session.collectionId })
        .catch(() => undefined);
      throw new Error(
        "Facility settings were saved, but the browser cache could not be updated. Reload Structures to retry.",
      );
    }
    finally {
      invalidateClientAssetRequests();
      window.dispatchEvent(new CustomEvent("assembly-line-facilities-changed"));
    }
    return payload;
  }
  catch (error) {
    throw new Error(error instanceof Error ? error.message : "Could not save facility settings.");
  }
}
