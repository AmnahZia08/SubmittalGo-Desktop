import { NextResponse, type NextRequest } from "next/server";
import { clearSessionCookie, jsonError } from "@/app/lib/auth/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const response = NextResponse.json({ ok: true as const });
    return await clearSessionCookie(response, request);
  } catch (error) {
    return jsonError(error);
  }
}
