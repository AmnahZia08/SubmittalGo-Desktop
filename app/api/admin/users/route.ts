import { NextResponse, type NextRequest } from "next/server";
import { AuthError } from "@/app/lib/auth/errors";
import { isSession, jsonError, requireSession } from "@/app/lib/auth/http";
import { createUser } from "@/app/lib/auth/services";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const session = await requireSession(request, "admin");
    if (!isSession(session)) return session;

    let body: { name?: string };
    try {
      body = (await request.json()) as { name?: string };
    } catch {
      throw new AuthError("Invalid request.");
    }

    const user = await createUser({
      name: typeof body.name === "string" ? body.name : "",
    });
    return NextResponse.json({ ok: true as const, user }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
