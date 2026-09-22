import { NextResponse, type NextRequest } from "next/server";
import { AuthError } from "@/app/lib/auth/errors";
import { isSession, jsonError, requireSession } from "@/app/lib/auth/http";
import { getTenantWithUsers, updateTenant } from "@/app/lib/auth/services";

export const dynamic = "force-dynamic";

/** Load the single company for this deployment, plus its users. */
export async function GET(request: NextRequest) {
  try {
    const session = await requireSession(request, "admin");
    if (!isSession(session)) return session;
    return NextResponse.json({ ok: true as const, ...(await getTenantWithUsers()) });
  } catch (error) {
    return jsonError(error);
  }
}

/** Update tenant company name and/or seat limit. */
export async function PATCH(request: NextRequest) {
  try {
    const session = await requireSession(request, "admin");
    if (!isSession(session)) return session;

    let body: { name?: string; seatLimit?: number };
    try {
      body = (await request.json()) as { name?: string; seatLimit?: number };
    } catch {
      throw new AuthError("Invalid request.");
    }

    const company = await updateTenant({
      name: body.name,
      seatLimit:
        typeof body.seatLimit === "number"
          ? body.seatLimit
          : body.seatLimit !== undefined
            ? Number(body.seatLimit)
            : undefined,
    });
    return NextResponse.json({ ok: true as const, company });
  } catch (error) {
    return jsonError(error);
  }
}
