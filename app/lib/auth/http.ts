/**
 * HTTP helpers for auth API routes: cookies, session guards, and error JSON.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { CHALLENGE_COOKIE, SESSION_COOKIE, getAuthConfig } from "./config";
import { isAuthError } from "./errors";
import { destroySession, getSession } from "./services";
import type { AuthSession, SessionRole } from "./types";

export function cookieOptions() {
  const config = getAuthConfig();
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax" as const,
    path: "/",
  };
}

export function sessionCookieOptions() {
  const config = getAuthConfig();
  return {
    ...cookieOptions(),
    maxAge: config.sessionTtlDays * 24 * 60 * 60,
  };
}

export function challengeCookieOptions() {
  const config = getAuthConfig();
  return {
    ...cookieOptions(),
    maxAge: config.challengeTtlMinutes * 60,
  };
}

export function jsonError(error: unknown) {
  if (isAuthError(error)) {
    return NextResponse.json(
      { ok: false as const, message: error.message, code: error.code },
      { status: error.status },
    );
  }
  console.error(error);
  return NextResponse.json(
    { ok: false as const, message: "Unexpected server error." },
    { status: 500 },
  );
}

export function readCookie(request: NextRequest, name: string): string | undefined {
  return request.cookies.get(name)?.value;
}

/** Full DB-backed session validation (use in API routes). */
export async function getSessionFromRequest(request: NextRequest): Promise<AuthSession | null> {
  return getSession(readCookie(request, SESSION_COOKIE));
}

export async function requireSession(
  request: NextRequest,
  role?: SessionRole,
): Promise<AuthSession | NextResponse> {
  const session = await getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { ok: false as const, message: "Authentication required." },
      { status: 401 },
    );
  }
  if (role && session.role !== role) {
    return NextResponse.json(
      { ok: false as const, message: "Not authorized." },
      { status: 403 },
    );
  }
  return session;
}

export function isSession(value: AuthSession | NextResponse): value is AuthSession {
  return !(value instanceof NextResponse);
}

export function attachSessionCookie(response: NextResponse, sessionToken: string) {
  response.cookies.set(SESSION_COOKIE, sessionToken, sessionCookieOptions());
  return response;
}

export function attachChallengeCookie(response: NextResponse, challengeId: string) {
  response.cookies.set(CHALLENGE_COOKIE, challengeId, challengeCookieOptions());
  return response;
}

export async function clearSessionCookie(response: NextResponse, request?: NextRequest) {
  if (request) await destroySession(readCookie(request, SESSION_COOKIE));
  response.cookies.set(SESSION_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
  return response;
}

export function clearChallengeCookie(response: NextResponse) {
  response.cookies.set(CHALLENGE_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
  return response;
}
