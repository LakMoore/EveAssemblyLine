import { NextResponse } from "next/server";
import {
  blueprintContractLookupRequestSchema,
  findPublicBlueprintContracts,
} from "@/lib/esi/contracts";
import { marketHubs } from "@/lib/reference/marketHubs";

/** Returns cached, normalized BPC candidates without exposing raw public contracts. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const parsed = blueprintContractLookupRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid blueprint-contract lookup request.", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  if (!marketHubs.some((hub) => hub.regionId === parsed.data.regionId)) {
    return NextResponse.json(
      { error: "Select a supported public market region." },
      { status: 400 },
    );
  }
  try {
    const result = await findPublicBlueprintContracts(parsed.data);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  }
  catch {
    return NextResponse.json(
      { error: "Public blueprint-contract candidates are temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
