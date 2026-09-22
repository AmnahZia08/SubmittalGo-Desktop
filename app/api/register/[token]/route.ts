import { NextResponse, type NextRequest } from "next/server";
import { CHALLENGE_COOKIE } from "@/app/lib/auth/config";
import {
  attachChallengeCookie,
  attachSessionCookie,
  clearChallengeCookie,
  jsonError,
  readCookie,
} from "@/app/lib/auth/http";
import { lookupInvitation } from "@/app/lib/auth/services";
import { beginRegistration, finishRegistration } from "@/app/lib/auth/webauthn";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

export async function GET(request: NextRequest, ctx: Ctx) {
  try {
    const { token } = await ctx.params;
    const preview = request.nextUrl.searchParams.get("preview") === "1";
    if (preview) {
      const { company, user, invitation } = await lookupInvitation(token);
      return NextResponse.json({
        ok: true as const,
        userName: user.name,
        companyName: company.name,
        expiresAt: invitation.expiresAt,
      });
    }

    const { challengeId, options } = await beginRegistration(token);
    const response = NextResponse.json({ ok: true as const, options });
    attachChallengeCookie(response, challengeId);
    return response;
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest, ctx: Ctx) {
  try {
    const { token } = await ctx.params;
    const responseBody = (await request.json()) as RegistrationResponseJSON;
    const { sessionToken } = await finishRegistration({
      rawToken: token,
      challengeId: readCookie(request, CHALLENGE_COOKIE),
      response: responseBody,
    });
    const response = NextResponse.json({ ok: true as const });
    attachSessionCookie(response, sessionToken);
    clearChallengeCookie(response);
    return response;
  } catch (error) {
    return jsonError(error);
  }
}
