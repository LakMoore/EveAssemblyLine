import assert from "node:assert/strict";
import test from "node:test";
import {
  collectRequiredStationMoons,
  collectRequiredStationPlanets,
  getStationNamingRequirements,
} from "./stationNamingIndex";

function* lines(records: unknown[]) {
  for (const record of records) yield JSON.stringify(record);
}

void test("selects station moons in one pass and collects their parent planet IDs", async () => {
  const requirements = getStationNamingRequirements([
    { orbitID: 100, ownerID: 200, operationID: 300 },
    { orbitID: 400, ownerID: 200, operationID: 301 },
  ]);
  const moons = await collectRequiredStationMoons(
    lines([
      { _key: 100, orbitID: 10, orbitIndex: 2, uniqueName: { en: "Moon A" }, statistics: "unused" },
      { _key: 999, orbitID: 20, orbitIndex: 1, uniqueName: { en: "Unused moon" } },
      { _key: 400, orbitID: 40, orbitIndex: 3 },
    ]),
    requirements.moonIds,
    requirements.planetIds,
  );

  assert.deepEqual([...moons.keys()], [100, 400]);
  assert.deepEqual([...requirements.planetIds], [100, 400, 10, 40]);
  assert.deepEqual(
    moons.get(100),
    {
      _key: 100,
      orbitID: 10,
      orbitIndex: 2,
      uniqueName: { en: "Moon A" },
    },
  );
});

void test("retains only required planet names and handles stations orbiting planets directly", async () => {
  const planets = await collectRequiredStationPlanets(
    lines([
      { _key: 10, uniqueName: { en: "Planet A" }, attributes: "unused" },
      { _key: 20, uniqueName: { en: "Unused planet" } },
    ]),
    new Set([10]),
  );

  assert.deepEqual([...planets.values()], [{ _key: 10, uniqueName: { en: "Planet A" } }]);
});
