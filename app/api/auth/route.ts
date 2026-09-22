import { NextResponse, type NextRequest } from "next/server";
import { CHALLENGE_COOKIE } from "@/app/lib/auth/config";
import {
  attachChallengeCookie,
  attachSessionCookie,
  clearChallengeCookie,
  jsonError,
  readCookie,
} from "@/app/lib/auth/http";
import { beginAuthentication, finishAuthentication } from "@/app/lib/auth/webauthn";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { challengeId, options } = await beginAuthentication();
    const response = NextResponse.json({ ok: true as const, options });
    attachChallengeCookie(response, challengeId);
    return response;
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const responseBody = (await request.json()) as AuthenticationResponseJSON;
    const { sessionToken } = await finishAuthentication({
      challengeId: readCookie(request, CHALLENGE_COOKIE),
      response: responseBody,
    });
    const response = NextResponse.json({ ok: true as const, role: "user" as const });
    attachSessionCookie(response, sessionToken);
    clearChallengeCookie(response);
    return response;
  } catch (error) {
    return jsonError(error);
  }
}
