import { z } from "zod";
import type { SdeLanguage } from "./languages";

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

/** Loads and validates the public SDE station catalogue without character authentication. */
export async function fetchStationLocations(language: SdeLanguage): Promise<StationLocation[]> {
  const response = await fetch(`/api/reference/stations?catalogue=true&language=${language}`);
  if (!response.ok) throw new Error("Could not load SDE stations. Reload Planner to try again.");
  const parsed = stationCatalogueSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("The SDE station catalogue is invalid or unavailable.");
  return parsed.data.items;
}
