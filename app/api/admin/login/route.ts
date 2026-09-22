import { NextResponse, type NextRequest } from "next/server";
import { AuthError } from "@/app/lib/auth/errors";
import {
  attachSessionCookie,
  clearChallengeCookie,
  jsonError,
} from "@/app/lib/auth/http";
import { createAdminSession, verifyAdminCredentials } from "@/app/lib/auth/services";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    let body: { identifier?: string; password?: string };
    try {
      body = (await request.json()) as { identifier?: string; password?: string };
    } catch {
      throw new AuthError("Invalid request.");
    }

    const identifier = typeof body.identifier === "string" ? body.identifier : "";
    const password = typeof body.password === "string" ? body.password : "";
    verifyAdminCredentials(identifier, password);

    const sessionToken = await createAdminSession();
    const response = NextResponse.json({ ok: true as const, role: "admin" as const });
    attachSessionCookie(response, sessionToken);
    clearChallengeCookie(response);
    return response;
  } catch (error) {
    return jsonError(error);
  }
}
