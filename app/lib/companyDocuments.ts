/**
 * Company documents live in `public/company-documents/`.
 * Dropdown labels are derived from filenames: hyphens become spaces, each word is capitalized.
 */

export type CompanyDocument = {
  /** Display label, e.g. "Trade License" or "ISO 14001 2027". */
  label: string;
  /** Original filename on disk, e.g. "Trade-License.pdf". */
  fileName: string;
  /** Public URL path used to fetch the file. */
  path: string;
};

/** Turn `Trade-License.pdf` / `VAT certificate.pdf` into a readable dropdown label. */
export function formatCompanyDocumentLabel(fileName: string): string {
  const base = fileName.replace(/\.pdf$/i, "").trim();
  return base
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function toCompanyDocument(fileName: string): CompanyDocument {
  return {
    label: formatCompanyDocumentLabel(fileName),
    fileName,
    path: `/company-documents/${encodeURIComponent(fileName)}`,
  };
}

export async function fetchCompanyDocuments(): Promise<CompanyDocument[]> {
  const res = await fetch("/api/company-documents", { cache: "no-store" });
  const data: unknown = await res.json().catch(() => null);
  const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  if (!res.ok) {
    throw new Error(
      typeof obj?.message === "string" ? obj.message : "Failed to load company documents.",
    );
  }
  const list = Array.isArray(obj?.documents) ? obj.documents : [];
  return list.flatMap((row: unknown) => {
    if (!row || typeof row !== "object") return [];
    const r = row as Record<string, unknown>;
    if (
      typeof r.label !== "string" ||
      typeof r.fileName !== "string" ||
      typeof r.path !== "string"
    ) {
      return [];
    }
    return [{ label: r.label, fileName: r.fileName, path: r.path } satisfies CompanyDocument];
  });
}

export async function loadCompanyDocument(doc: CompanyDocument): Promise<File> {
  const res = await fetch(doc.path);
  if (!res.ok) throw new Error("Failed to load company document.");

  const blob = await res.blob();
  return new File([blob], doc.fileName, {
    type: "application/pdf",
    lastModified: Date.now(),
  });
}
