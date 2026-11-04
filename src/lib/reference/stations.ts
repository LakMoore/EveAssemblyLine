import { z } from "zod";
import type { SdeLanguage } from "./languages";
import { loadEndpointRecord, saveEndpointResponse } from "@/lib/client/refreshCache";

/** Public NPC station metadata derived exclusively from the installed SDE. */
export const stationLocationSchema = z.object({
  locationId: z.number().int().positive(),
  systemId: z.number().int().positive(),
  systemName: z.string().min(1),
  name: z.string().min(1),
  kind: z.literal("station"),
  baseYield: z.number().nonnegative(),
  baseManufacturingMe: z.literal(0),
});

/** A selectable SDE station, with stable IDs and localized display metadata. */
export type StationLocation = z.infer<typeof stationLocationSchema>;

const stationCatalogueSchema = z.object({ items: z.array(stationLocationSchema).min(1) });

type StationCatalogueServices = {
  read: typeof loadEndpointRecord;
  save: typeof saveEndpointResponse;
  fetch: typeof fetch;
};

/** Deduplicates callers and validates persistent ETag-backed catalogues shared across pages. */
export function createStationCatalogueLoader(services: StationCatalogueServices) {
  const requests = new Map<SdeLanguage, Promise<StationLocation[]>>();
  const catalogues = new Map<SdeLanguage, StationLocation[]>();

  return function load(language: SdeLanguage): Promise<StationLocation[]> {
    const resolved = catalogues.get(language);
    if (resolved) return Promise.resolve(resolved);
    const pending = requests.get(language);
    if (pending) return pending;

    let request: Promise<StationLocation[]>;
    request = (async () => {
      const cacheKey = `station-catalogue:${language}`;
      const cachedRecord = await services.read<unknown>(cacheKey).catch(() => null);
      const cached = stationCatalogueSchema.safeParse(cachedRecord?.data);
      const etag = cached.success ? cachedRecord?.etag : undefined;
      try {
        const response = await services.fetch(
          `/api/reference/stations?catalogue=true&language=${language}`,
          { headers: etag ? { "If-None-Match": etag } : undefined },
        );
        if (response.status === 304 && cached.success) {
          catalogues.set(language, cached.data.items);
          return cached.data.items;
        }
        if (!response.ok) {
          if (cached.success) {
            catalogues.set(language, cached.data.items);
            return cached.data.items;
          }
          throw new Error("Could not load SDE stations. Reload Planner to try again.");
        }
        const parsed = stationCatalogueSchema.safeParse(await response.json());
        if (!parsed.success) {
          throw new Error("The SDE station catalogue is invalid or unavailable.");
        }
        catalogues.set(language, parsed.data.items);
        await services
          .save(
            cacheKey,
            `/api/reference/stations?catalogue=true&language=${language}`,
            parsed.data,
            response.headers.get("ETag") ?? undefined,
          )
          .catch(() => undefined);
        return parsed.data.items;
      }
      catch (error) {
        if (cached.success) {
          catalogues.set(language, cached.data.items);
          return cached.data.items;
        }
        throw error;
      }
    })().finally(() => {
      if (requests.get(language) === request) requests.delete(language);
    });
    requests.set(language, request);
    return request;
  };
}

const loadStationCatalogue = createStationCatalogueLoader({
  read: loadEndpointRecord,
  save: saveEndpointResponse,
  fetch: (input, init) => fetch(input, init),
});

/** Loads the public SDE station catalogue without character authentication. */
export function fetchStationLocations(language: SdeLanguage): Promise<StationLocation[]> {
  return loadStationCatalogue(language);
}
