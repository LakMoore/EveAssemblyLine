import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createCodeVerifier,
  getAuthorizeUrl,
  authorizationScopes,
  savePendingAuth,
  pendingAuthTtlMs,
} from "@/lib/auth/eveSso";
import { getRequestCookie, sessionCookieName } from "@/lib/auth/session";

/** Returns the browser-facing request origin, including reverse-proxy headers. */
function getRequestOrigin(request: Request): string {
  const requestUrl = new URL(request.url);
  const forwardedHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
    ?? request.headers.get("host")
    ?? requestUrl.host;
  const forwardedProtocol =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
    ?? requestUrl.protocol.slice(0, -1);
  return new URL(`${forwardedProtocol}://${forwardedHost}`).origin;
}

/** Returns the configured callback origin, or the request origin when no callback is configured. */
function getPublicOrigin(request: Request): string {
  const configuredCallback = process.env.EVE_CALLBACK_URL;
  return configuredCallback ? new URL(configuredCallback).origin : getRequestOrigin(request);
}

function getReturnPath(request: Request) {
  const referer = request.headers.get("referer");
  if (!referer) return "/";
  try {
    const refererUrl = new URL(referer);
    if (refererUrl.origin !== getPublicOrigin(request)) return "/";
    return `${refererUrl.pathname}${refererUrl.search}`;
  }
  catch {
    return "/";
  }
}

export async function GET(request: Request) {
  const publicOrigin = getPublicOrigin(request);
  const sessionId = getRequestCookie(request, sessionCookieName);
  if (getRequestOrigin(request) !== publicOrigin) {
    if (sessionId) {
      return NextResponse.json(
        {
          error: `Open ${publicOrigin} and start EVE SSO there. Your current session cannot be transferred between hosts.`,
        },
        { status: 409 },
      );
    }
    const canonicalStartUrl = new URL(request.url);
    const destination = new URL(publicOrigin);
    canonicalStartUrl.protocol = destination.protocol;
    canonicalStartUrl.host = destination.host;
    return NextResponse.redirect(canonicalStartUrl);
  }

  const requestedCharacterId = Number(new URL(request.url).searchParams.get("characterId"));
  const state = randomUUID();
  const codeVerifier = createCodeVerifier();
  const redirectUri =
    process.env.EVE_CALLBACK_URL ?? `${getPublicOrigin(request)}/api/auth/eve/callback`;
  await savePendingAuth(
    state,
    {
      scopes: authorizationScopes,
      redirectUri,
      codeVerifier,
      sessionId,
      returnPath: getReturnPath(request),
      ...(Number.isInteger(requestedCharacterId) && requestedCharacterId > 0
        ? { reauthorizeCharacterId: requestedCharacterId }
        : {}),
      expiresAt: new Date(Date.now() + pendingAuthTtlMs).toISOString(),
    },
  );
  const response = NextResponse.redirect(
    getAuthorizeUrl(state, codeVerifier, authorizationScopes, redirectUri),
  );
  response.cookies.set(
    "assembly_line_sso_state",
    state,
    {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: Math.floor(pendingAuthTtlMs / 1000),
    },
  );
  return response;
}
