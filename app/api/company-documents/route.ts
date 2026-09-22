import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { toCompanyDocument } from "@/app/lib/companyDocuments";

export const dynamic = "force-dynamic";

/** Lists every document in `public/company-documents` for the attachment dropdowns. */
export async function GET() {
  try {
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
    const message = error instanceof Error ? error.message : "Failed to list company documents.";
    return NextResponse.json({ ok: false as const, message }, { status: 500 });
  }
}
