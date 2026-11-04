import { z } from "zod";
import type { FacilityResponse } from "@/lib/planning/facilities";
import { sdeLanguages, type SdeLanguage } from "@/lib/reference/languages";
import { deleteEndpointRecord, loadEndpointRecord, saveEndpointResponse } from "./refreshCache";

const activitySchema = z.object({
  available: z.boolean(),
  taxRate: z.number().optional(),
  baseYield: z.number().optional(),
  jobDuration: z.number().optional(),
  materialConsumption: z.number().optional(),
  jobCost: z.number().optional(),
  rawJobDurationMultiplier: z.number().optional(),
  rawMaterialConsumptionMultiplier: z.number().optional(),
  rawJobCostMultiplier: z.number().optional(),
});

const groupBonusSchema = z.object({
  manufacturingMaterialMultiplier: z.number(),
  manufacturingMaterialPercentage: z.number(),
  manufacturingTimeMultiplier: z.number(),
  manufacturingTimePercentage: z.number(),
  reactionMaterialMultiplier: z.number(),
  reactionMaterialPercentage: z.number(),
  reactionTimeMultiplier: z.number(),
  reactionTimePercentage: z.number(),
});

/** Validates computed facilities at both the HTTP and persistent browser-cache boundaries. */
export const facilityResponseSchema = z.object({
  facilities: z.array(
    z.object({
      id: z.union([z.number().int().positive(), z.string().min(1)]),
      name: z.string(),
      locationType: z.enum(["station", "structure"]),
      typeId: z.number().int().nonnegative(),
      systemId: z.number().int().positive(),
      systemName: z.string().optional(),
      sizeId: z.number(),
      securityStatus: z.number().optional(),
      systemCostIndices: z.record(z.string(), z.number()),
      activities: z.object({
        reprocessing: activitySchema,
        manufacturing: activitySchema.extend({
          standard: activitySchema,
          capital: activitySchema,
          supercapital: activitySchema,
        }),
        reactions: activitySchema.extend({
          biochemical: activitySchema,
          composite: activitySchema,
          hybrid: activitySchema,
        }),
        meResearch: activitySchema,
        teResearch: activitySchema,
        invention: activitySchema,
        copying: activitySchema,
      }),
      buildTypeGroups: z.record(z.string(), groupBonusSchema),
      services: z.array(z.object({ name: z.string(), state: z.string() })),
      rigTypeIds: z.array(z.number().int().positive()),
      settingsLastModified: z.string(),
    }),
  ),
});

/** Authenticated ownership boundary for a private facilities response. */
export type FacilityCacheScope = { snapshotScope: string; collectionId: string };

/** Browser persistence and HTTP operations replaceable by isolated cache tests. */
type FacilityCacheServices = {
  read: typeof loadEndpointRecord;
  save: typeof saveEndpointResponse;
  remove: typeof deleteEndpointRecord;
  fetch: typeof fetch;
};

/** Creates a session-scoped, language-aware facilities cache shared by loading and publishing. */
export function createFacilitiesCache(services: FacilityCacheServices) {
  const requests = new Map<string, Promise<FacilityResponse>>();
  const epoch = crypto.randomUUID();
  let generation = 0;
  let persistence = Promise.resolve();
  let publication: Promise<void> | undefined;
  const invalidatedKeys = new Set<string>();

  /** Orders writes so an obsolete GET cannot recreate a translation after publication removes it. */
  function persist(operation: () => Promise<void>): Promise<void> {
    const queued = persistence.then(operation);
    persistence = queued.catch(() => undefined);
    return queued;
  }

  /** Includes both ownership identifiers so language alone can never authorize cached data. */
  function cacheKey(scope: FacilityCacheScope, language: SdeLanguage): string {
    return `facilities:${JSON.stringify([scope.snapshotScope, scope.collectionId, language])}`;
  }

  /** Coalesces consumers and uses persistent data unless a refresh is explicitly requested. */
  function load(
    scope: FacilityCacheScope,
    language: SdeLanguage,
    reload = false,
  ): Promise<FacilityResponse> {
    const key = cacheKey(scope, language);
    const pending = requests.get(key);
    if (pending) return pending;
    const currentGeneration = generation;
    const request = (async () => {
      await publication;
      if (currentGeneration !== generation) return load(scope, language);
      if (!reload && !invalidatedKeys.has(key)) {
        const cached = await services.read(key).catch(() => null);
        if (currentGeneration !== generation) return load(scope, language);
        const parsed = facilityResponseSchema.safeParse(cached?.data);
        if (cached?.scope === scope.snapshotScope && parsed.success) return parsed.data;
      }
      const url = `/api/facilities?language=${language}`;
      const response = await services.fetch(
        url,
        {
          cache: "no-store",
          headers: { "x-facility-collection": scope.collectionId },
        },
      );
      if (!response.ok) throw new Error("Could not load facilities.");
      const parsed = facilityResponseSchema.safeParse(await response.json());
      if (!parsed.success) throw new Error("The server returned invalid facilities.");
      if (currentGeneration === generation) {
        await persist(async () => {
          if (currentGeneration !== generation) return;
          await services.save(
            key,
            url,
            parsed.data,
            undefined,
            scope.snapshotScope,
            { epoch, value: currentGeneration },
          );
          if (currentGeneration === generation) invalidatedKeys.delete(key);
        }).catch(() => undefined);
      }
      if (currentGeneration !== generation) return load(scope, language);
      return parsed.data;
    })().finally(() => {
      if (requests.get(key) === request) requests.delete(key);
    });
    requests.set(key, request);
    return request;
  }

  /** Prevents requests from a previous authentication or settings generation from being reused. */
  function invalidate(): void {
    generation++;
    requests.clear();
  }

  /** Discards every language after a server save whose calculated response could not be cached. */
  async function discard(scope: FacilityCacheScope): Promise<void> {
    invalidate();
    for (const { code } of sdeLanguages) invalidatedKeys.add(cacheKey(scope, code));
    await persist(async () => {
      await Promise.all(sdeLanguages.map(({ code }) => services.remove(cacheKey(scope, code))));
    });
  }

  /** Replaces calculated settings and invalidates translations calculated before this save. */
  async function publish(
    scope: FacilityCacheScope,
    language: SdeLanguage,
    data: FacilityResponse,
  ): Promise<void> {
    const parsed = facilityResponseSchema.safeParse(data);
    if (!parsed.success) throw new Error("The server returned invalid facilities.");
    invalidate();
    for (const { code } of sdeLanguages) invalidatedKeys.add(cacheKey(scope, code));
    const publishedGeneration = generation;
    const request = persist(async () => {
      await Promise.all(sdeLanguages.map(({ code }) => services.remove(cacheKey(scope, code))));
      await services.save(
        cacheKey(scope, language),
        `/api/facilities?language=${language}`,
        parsed.data,
        undefined,
        scope.snapshotScope,
        { epoch, value: publishedGeneration },
      );
      if (publishedGeneration === generation) invalidatedKeys.delete(cacheKey(scope, language));
    }).finally(() => {
      if (publication === request) publication = undefined;
    });
    publication = request;
    await request;
  }

  return { load, publish, invalidate, discard };
}

/** Shared browser cache; no unscoped legacy facility records are consumed. */
export const facilitiesCache = createFacilitiesCache({
  read: loadEndpointRecord,
  save: saveEndpointResponse,
  remove: deleteEndpointRecord,
  fetch: (input, init) => fetch(input, init),
});
