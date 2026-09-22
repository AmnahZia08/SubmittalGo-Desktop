import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { isSession, jsonError, requireSession } from "@/app/lib/auth/http";
import { toCompanyDocument } from "@/app/lib/companyDocuments";

export const dynamic = "force-dynamic";

/** Lists every document in `public/company-documents` for the attachment dropdowns. */
export async function GET(request: NextRequest) {
  try {
    const session = await requireSession(request);
    if (!isSession(session)) return session;

    const dir = path.join(process.cwd(), "public", "company-documents");
    let entries: string[] = [];
    try {
      entries = await fs.readdir(dir);
    } catch {
      entries = [];
    }

    const documents = entries
      .filter((name) => name.toLowerCase().endsWith(".pdf") && !name.startsWith("."))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .map(toCompanyDocument);

    return NextResponse.json({ ok: true as const, documents });
  } catch (error) {
    return jsonError(error);
  }
}
