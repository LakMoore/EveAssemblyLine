import { getStations, getSystems } from "@/cache/services/sdeCache";
import { getStationNamingData } from "@/lib/sde/loader";
import type { SdeLanguage } from "./languages";
import type { StationLocation } from "./stations";

const catalogues = new Map<SdeLanguage, Promise<StationLocation[]>>();

/** Formats an SDE celestial index in the Roman notation used for planet names. */
function romanCelestialIndex(index: number): string {
  let remaining = index;
  let result = "";
  for (const [value, symbol] of [
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ] as const) {
    while (remaining >= value) {
      result += symbol;
      remaining -= value;
    }
  }
  return result;
}

/** Builds station names from SDE owner, operation, and orbit metadata, never from ESI. */
async function buildStationLocations(language: SdeLanguage): Promise<StationLocation[]> {
  const [stations, systems, naming] = await Promise.all([
    getStations(),
    getSystems(),
    getStationNamingData(),
  ]);
  if (stations.size === 0) throw new Error("SDE stations are missing. Run npm run sde:prepare.");
  return [...stations.values()].map((station) => {
    const system = systems.get(station.solarSystemID);
    const corporation = naming.corporations.get(station.ownerID);
    const operation = naming.operations.get(station.operationID);
    const systemName = system?.name[language] ?? system?.name.en;
    const corporationName = corporation?.name[language] ?? corporation?.name.en;
    const operationName = operation?.operationName[language] ?? operation?.operationName.en;
    if (!systemName || !corporationName || (station.useOperationName && !operationName)) {
      throw new Error(`SDE naming metadata is missing for station ${station._key}.`);
    }
    const moon = naming.moons.get(station.orbitID);
    const planet = naming.planets.get(moon?.orbitID ?? station.orbitID);
    const planetName =
      planet?.uniqueName?.[language]
      ?? planet?.uniqueName?.en
      ?? (station.celestialIndex === undefined
        ? systemName
        : `${systemName} ${romanCelestialIndex(station.celestialIndex)}`);
    const orbitName =
      moon?.uniqueName?.[language]
      ?? moon?.uniqueName?.en
      ?? (moon ? `${planetName} - Moon ${moon.orbitIndex}` : planetName);
    return {
      locationId: station._key,
      systemId: station.solarSystemID,
      systemName,
      name: `${orbitName} - ${corporationName}${station.useOperationName ? ` ${operationName}` : ""}`,
      kind: "station",
      baseYield: station.reprocessingEfficiency * 100,
      baseManufacturingMe: 0,
    };
  });
}

/** Returns the process-cached public station catalogue; failed loads can be retried. */
export function getStationLocations(language: SdeLanguage): Promise<StationLocation[]> {
  const cached = catalogues.get(language);
  if (cached) return cached;
  const pending = buildStationLocations(language).catch((error: unknown) => {
    catalogues.delete(language);
    throw error;
  });
  catalogues.set(language, pending);
  return pending;
}
