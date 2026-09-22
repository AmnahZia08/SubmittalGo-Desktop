import { NextResponse, type NextRequest } from "next/server";
import { AuthError } from "@/app/lib/auth/errors";
import { isSession, jsonError, requireSession } from "@/app/lib/auth/http";
import { updateUser } from "@/app/lib/auth/services";
import type { UserStatus } from "@/app/lib/auth/types";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, ctx: Ctx) {
  try {
    const session = await requireSession(request, "admin");
    if (!isSession(session)) return session;
    const { id } = await ctx.params;

    let body: { name?: string; status?: UserStatus };
    try {
      body = (await request.json()) as { name?: string; status?: UserStatus };
    } catch {
      throw new AuthError("Invalid request.");
    }

    const user = await updateUser(id, { name: body.name, status: body.status });
    return NextResponse.json({ ok: true as const, user });
  } catch (error) {
    return jsonError(error);
  }
}
