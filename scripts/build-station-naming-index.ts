import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import type {
  NpcCorporationsRecord,
  NpcStationsRecord,
  StationOperationsRecord,
} from "@/lib/sde/generated";
import {
  collectRequiredStationMoons,
  collectRequiredStationPlanets,
  getStationNamingRequirements,
} from "@/lib/sde/stationNamingIndex";

const rawDir = resolve(".next/cache/assemblyline-sde/raw");
const processedDir = resolve("sde/processed");

/** Reads a small processed table that has already been normalized by parse-sde. */
async function readProcessedRecords<RecordType>(fileName: string): Promise<RecordType[]> {
  const parsed: unknown = JSON.parse(await readFile(join(processedDir, fileName), "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`Processed SDE table ${fileName} is unavailable.`);
  return parsed as RecordType[];
}

/** Builds only station-referenced names, scanning the large celestial JSONL tables sequentially. */
async function main(): Promise<void> {
  const [stations, corporations, operations] = await Promise.all([
    readProcessedRecords<NpcStationsRecord>("npcStations.json"),
    readProcessedRecords<NpcCorporationsRecord>("npcCorporations.json"),
    readProcessedRecords<StationOperationsRecord>("stationOperations.json"),
  ]);
  const requirements = getStationNamingRequirements(stations);
  const moons = await collectRequiredStationMoons(
    createInterface({
      input: createReadStream(join(rawDir, "mapMoons.jsonl")),
      crlfDelay: Infinity,
    }),
    requirements.moonIds,
    requirements.planetIds,
  );
  const planets = await collectRequiredStationPlanets(
    createInterface({
      input: createReadStream(join(rawDir, "mapPlanets.jsonl")),
      crlfDelay: Infinity,
    }),
    requirements.planetIds,
  );
  const indexedCorporations = corporations
    .filter((record) => requirements.corporationIds.has(record._key))
    .map(({ _key, name }) => ({ _key, name }));
  const indexedOperations = operations
    .filter((record) => requirements.operationIds.has(record._key))
    .map(({ _key, operationName }) => ({ _key, operationName }));
  const indexedCorporationIds = new Set(indexedCorporations.map((record) => record._key));
  const missingCorporationId = [...requirements.corporationIds].find(
    (corporationId) => !indexedCorporationIds.has(corporationId),
  );
  if (missingCorporationId !== undefined) {
    throw new Error(`Station naming data is missing corporation ${missingCorporationId}.`);
  }

  const index = {
    version: 1,
    corporations: indexedCorporations,
    operations: indexedOperations,
    planets: [...planets.values()],
    moons: [...moons.values()],
  };
  await writeFile(join(processedDir, "stationNaming.json"), JSON.stringify(index));
  console.log(
    `Built station naming index for ${stations.length} stations, ${moons.size} moons and ${planets.size} planets.`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
