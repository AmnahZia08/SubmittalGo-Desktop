import { NextResponse, type NextRequest } from "next/server";
import { isSession, jsonError, requireSession } from "@/app/lib/auth/http";
import { replaceUserDevice } from "@/app/lib/auth/services";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, ctx: Ctx) {
  try {
    const session = await requireSession(request, "admin");
    if (!isSession(session)) return session;
    const { id } = await ctx.params;
    const invitation = await replaceUserDevice(id);
    return NextResponse.json({
      ok: true as const,
      invitationUrl: invitation.url,
      expiresAt: invitation.invitation.expiresAt,
    });
  } catch (error) {
    return jsonError(error);
  }
}
