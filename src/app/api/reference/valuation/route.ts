import { NextResponse } from "next/server";
import { refreshValuation } from "@/lib/esi/valuation";
import { valuationRefreshSchema } from "@/lib/planning/simulator/valuationSnapshot";
import { marketHubs } from "@/lib/reference/marketHubs";

/** Refreshes bounded public industry and market snapshots, independently of simulation. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const parsed = valuationRefreshSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid valuation request.", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const market = parsed.data.market;
  const supported = marketHubs.some(
    (hub) =>
      hub.regionId === market.regionId
      && (
        market.stationId === undefined
        || (hub.stationId === market.stationId && hub.systemId === market.systemId)
      ),
  );
  if (!supported) {
    return NextResponse.json(
      { error: "Select a supported public market hub or its region." },
      { status: 400 },
    );
  }
  try {
    const snapshot = await refreshValuation(parsed.data);
    return NextResponse.json(snapshot, { headers: { "Cache-Control": "no-store" } });
  }
  catch {
    return NextResponse.json(
      { error: "Financial data is unavailable. The unpriced simulation remains usable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
