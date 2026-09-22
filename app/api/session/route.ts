import { NextResponse, type NextRequest } from "next/server";
import { getSessionFromRequest, jsonError } from "@/app/lib/auth/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const session = await getSessionFromRequest(request);
    if (!session) {
      return NextResponse.json({ ok: false as const, authenticated: false }, { status: 401 });
    }
    return NextResponse.json({
      ok: true as const,
      authenticated: true,
      role: session.role,
      userName: session.userName,
      companyName: session.companyName,
    });
  } catch (error) {
    return jsonError(error);
  }
}
