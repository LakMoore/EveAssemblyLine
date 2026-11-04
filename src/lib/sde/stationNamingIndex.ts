import { jsonrepair } from "jsonrepair";

export type StationNamingStation = {
  orbitID: number;
  ownerID: number;
  operationID: number;
};

export type StationMoonName = {
  _key: number;
  orbitID: number;
  orbitIndex: number;
  uniqueName?: Record<string, string>;
};

export type StationPlanetName = {
  _key: number;
  uniqueName?: Record<string, string>;
};

type StationNamingRequirements = {
  moonIds: Set<number>;
  planetIds: Set<number>;
  corporationIds: Set<number>;
  operationIds: Set<number>;
};

/** Derives only the moon, planet, owner and operation IDs referenced by stations. */
export function getStationNamingRequirements(
  stations: readonly StationNamingStation[],
): StationNamingRequirements {
  return {
    moonIds: new Set(stations.map((station) => station.orbitID)),
    planetIds: new Set(stations.map((station) => station.orbitID)),
    corporationIds: new Set(stations.map((station) => station.ownerID)),
    operationIds: new Set(stations.map((station) => station.operationID)),
  };
}

/** Yields JSONL records without retaining previously visited source records. */
async function* readJsonlRecords(lines: AsyncIterable<string> | Iterable<string>) {
  let pending = "";
  let startLine = 0;
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber++;
    if (!line.trim() && !pending) continue;
    if (!pending) startLine = lineNumber;
    pending += line;
    if (!line.trimEnd().endsWith("}")) continue;
    try {
      yield JSON.parse(pending) as unknown;
    }
    catch {
      try {
        yield JSON.parse(jsonrepair(pending)) as unknown;
      }
      catch (error) {
        throw new Error(
          `Invalid station naming JSONL record at line ${startLine}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    pending = "";
  }
  if (pending.trim()) {
    throw new Error(
      `Invalid station naming JSONL record at line ${startLine}: record was not terminated`,
    );
  }
}

function localizedNames(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(
    Object
      .entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

/** Scans moons once and retains only station moons plus their minimal naming fields. */
export async function collectRequiredStationMoons(
  lines: AsyncIterable<string> | Iterable<string>,
  requiredMoonIds: ReadonlySet<number>,
  requiredPlanetIds: Set<number>,
): Promise<Map<number, StationMoonName>> {
  const moons = new Map<number, StationMoonName>();
  for await (const value of readJsonlRecords(lines)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (!Number.isSafeInteger(record._key) || !requiredMoonIds.has(record._key as number)) continue;
    if (!Number.isSafeInteger(record.orbitID) || !Number.isSafeInteger(record.orbitIndex)) {
      throw new Error(`Station moon ${String(record._key)} has invalid orbit naming data.`);
    }
    const moon: StationMoonName = {
      _key: record._key as number,
      orbitID: record.orbitID as number,
      orbitIndex: record.orbitIndex as number,
    };
    const uniqueName = localizedNames(record.uniqueName);
    if (uniqueName) moon.uniqueName = uniqueName;
    moons.set(moon._key, moon);
    requiredPlanetIds.add(moon.orbitID);
  }
  return moons;
}

/** Scans planets once and retains only station planets and parents of selected moons. */
export async function collectRequiredStationPlanets(
  lines: AsyncIterable<string> | Iterable<string>,
  requiredPlanetIds: ReadonlySet<number>,
): Promise<Map<number, StationPlanetName>> {
  const planets = new Map<number, StationPlanetName>();
  for await (const value of readJsonlRecords(lines)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (!Number.isSafeInteger(record._key) || !requiredPlanetIds.has(record._key as number)) {
      continue;
    }
    const planet: StationPlanetName = { _key: record._key as number };
    const uniqueName = localizedNames(record.uniqueName);
    if (uniqueName) planet.uniqueName = uniqueName;
    planets.set(planet._key, planet);
  }
  return planets;
}
