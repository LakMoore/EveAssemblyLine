import { NextResponse } from "next/server";
import {
  getPublicContractPage,
  inspectBlueprintContractRequestSchema,
  inspectPublicBlueprintContract,
  publicContractPageRequestSchema,
} from "@/lib/esi/contracts";

/** Returns one bounded page of public contract listings for a selected region. */
export async function GET(request: Request) {
  const parsed = publicContractPageRequestSchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid public-contract page request." }, { status: 400 });
  }
  try {
    const result = await getPublicContractPage(parsed.data.regionId, parsed.data.page);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  }
  catch {
    return NextResponse.json(
      { error: "Public contract listings are temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

/** Verifies a selected listing and inspects its blueprint package in a bounded pair of ESI calls. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const parsed = inspectBlueprintContractRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid blueprint-contract inspection request.", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  try {
    const result = await inspectPublicBlueprintContract(parsed.data);
    if (!result) {
      return NextResponse.json(
        { error: "The contract was not found on the requested public listing page." },
        { status: 404 },
      );
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  }
  catch {
    return NextResponse.json(
      { error: "Public contract details are temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
