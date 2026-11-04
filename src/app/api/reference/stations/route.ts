import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionCharacterIds, getSessionFromRequest } from "@/lib/auth/session";
import { getSdeBuildNumber } from "@/cache/services/sdeCache";
import { createEtag, matchesIfNoneMatch } from "@/lib/server/etag";
import { getCollectionFacilities } from "@/lib/auth/tokensStore";
import {
  getKnownMarketStructureLocations,
  resolveMarketStations,
  searchMarketStations,
} from "@/lib/market/stations.server";
import { isSdeLanguage, type SdeLanguage } from "@/lib/reference/languages";
import { getStationLocations } from "@/lib/reference/stations.server";

const stationQuerySchema = z
  .object({
    stationId: z.coerce.number().int().positive().optional(),
    query: z.string().trim().min(2).max(100).optional(),
    catalogue: z.literal("true").optional(),
  })
  .refine(
    (value) =>
      [value.stationId, value.query, value.catalogue].filter((entry) => entry !== undefined).length
      === 1,
  );

/** Searches market locations or resolves one location for the Signals settings editor. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = stationQuerySchema.safeParse({
    stationId: url.searchParams.get("stationId") ?? undefined,
    query: url.searchParams.get("query") ?? undefined,
    catalogue: url.searchParams.get("catalogue") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          "Provide a station ID, a station name query, or catalogue=true, but not multiple modes.",
      },
      { status: 400 },
    );
  }
  const requestedLanguage = url.searchParams.get("language");
  const language: SdeLanguage = isSdeLanguage(requestedLanguage) ? requestedLanguage : "en";
  if (parsed.data.catalogue === "true") {
    try {
      const buildNumber = await getSdeBuildNumber();
      const etag = createEtag(JSON.stringify({ buildNumber, language }));
      const headers = {
        ETag: etag,
        "Cache-Control": "public, max-age=0, must-revalidate",
      };
      if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
        return new Response(null, { status: 304, headers });
      }
      return NextResponse.json({ items: await getStationLocations(language) }, { headers });
    }
    catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "SDE stations are unavailable." },
        { status: 503 },
      );
    }
  }
  try {
    const session = await getSessionFromRequest(request);
    const characterIds = session ? await getSessionCharacterIds(session) : [];
    const facilities = session?.collectionId
      ? Object.values((await getCollectionFacilities(session.collectionId)).facilities)
      : [];
    if (parsed.data.query !== undefined) {
      return NextResponse.json({
        items: await searchMarketStations(
          parsed.data.query,
          language,
          characterIds,
          session?.sessionId,
          facilities,
        ),
      });
    }
    const rootLocations = session
      ? await getKnownMarketStructureLocations(characterIds, session.sessionId, facilities)
      : undefined;
    const stationId = parsed.data.stationId;
    if (stationId === undefined) {
      return NextResponse.json({ error: "A station ID is required." }, { status: 400 });
    }
    const [station] = await resolveMarketStations([stationId], language, rootLocations);
    return NextResponse.json({ station });
  }
  catch (error) {
    const message = error instanceof Error ? error.message : "Station data is unavailable.";
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
