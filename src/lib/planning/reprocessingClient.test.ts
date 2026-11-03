import assert from "node:assert/strict";
import test from "node:test";
import {
  loadPlannerReprocessingEfficiencies,
  mergePlannerStockpileEfficiencies,
  requestReprocessingEfficiencies,
} from "./reprocessingClient";
import type { ClientPlanStockpile } from "./types";

void test("fills missing efficiencies without overwriting newer snapshots or refinery edits", () => {
  const stockpile: ClientPlanStockpile = {
    id: "offline",
    name: "Edited name",
    locations: {
      stock: 1,
      manufacturing: 1,
      reactions: 1,
      reprocessing: 1,
      copying: 1,
      invention: 1,
    },
    items: [],
  };
  const calculated = { ...stockpile, name: "Old name", reprocessingEfficiencies: { 123: 50 } };
  assert.deepEqual(
    mergePlannerStockpileEfficiencies(stockpile, calculated),
    {
      ...stockpile,
      reprocessingEfficiencies: calculated.reprocessingEfficiencies,
    },
  );
  const newer = { ...stockpile, reprocessingEfficiencies: { 123: 80 } };
  assert.strictEqual(mergePlannerStockpileEfficiencies(newer, calculated), newer);
  const moved = { ...stockpile, locations: { ...stockpile.locations, reprocessing: 2 } };
  assert.strictEqual(mergePlannerStockpileEfficiencies(moved, calculated), moved);
});

void test("calculates disconnected planner defaults without authenticated facility dependencies", async (context) => {
  const requestedUrls: string[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === "/api/auth/session") {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: false, characters: [] })),
        );
      }
      assert.equal(url, "/api/compress/efficiencies");
      assert.equal(
        init?.body,
        JSON.stringify({
          reprocessingProfile: {
            structureTypeId: 0,
            rigTypeIds: [],
            skillLevels: {},
            implantLevel: 0,
          },
        }),
      );
      return Promise.resolve(new Response(JSON.stringify({ efficiencies: { 123: 50 } })));
    },
  );
  assert.deepEqual(await loadPlannerReprocessingEfficiencies("en", 60_003_760, null), { 123: 50 });
  assert.deepEqual(requestedUrls, ["/api/auth/session", "/api/compress/efficiencies"]);
});

void test("does not replace a failed SDE calculation with fabricated efficiencies", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "SDE is unavailable" }), { status: 503 }),
      ),
  );
  await assert.rejects(
    requestReprocessingEfficiencies({
      structureTypeId: 0,
      rigTypeIds: [],
      skillLevels: {},
      implantLevel: 0,
    }),
    /SDE is unavailable/,
  );
});
