import type { SimulationRequestV1, SimulationResultV2 } from "@/lib/planning/simulator/types";
import { collectValuationRequirements } from "@/lib/planning/simulator/valuation";
import { valuationSnapshotSchema } from "@/lib/planning/simulator/valuationSnapshot";

/** Refreshes only discovered financial dependencies, then records them in a replayable final run. */
export async function refreshSimulationValuation(
  request: SimulationRequestV1,
  discovered: SimulationResultV2,
): Promise<SimulationResultV2> {
  if (!request.valuationSettings) return discovered;
  try {
    const refreshed = await fetch(
      "/api/reference/valuation",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...request.valuationSettings,
          ...collectValuationRequirements(discovered),
        }),
      },
    );
    if (!refreshed.ok) throw new Error("Financial refresh unavailable.");
    const snapshot = valuationSnapshotSchema.safeParse(await refreshed.json());
    if (!snapshot.success) throw new Error("Financial refresh returned invalid data.");
    const response = await fetch(
      "/api/plan/simulate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...request, valuation: snapshot.data }),
      },
    );
    if (!response.ok) throw new Error("Financial simulation unavailable.");
    const valued = (await response.json()) as SimulationResultV2;
    return {
      ...valued,
      metadata: {
        ...valued.metadata,
        planningInputHash: discovered.metadata.normalizedInputHash,
      },
    };
  }
  catch {
    return {
      ...discovered,
      metadata: {
        ...discovered.metadata,
        valuationError:
          "Financial data could not be refreshed. Quantities remain available; simulate again to retry pricing.",
      },
    };
  }
}
