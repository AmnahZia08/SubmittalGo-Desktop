import { writeState } from "./durableState";
import { putFile } from "./fileStore";
import { asPdfFile, getPdfPageCount } from "./pdf/pdfFiles";

export const CUSTOM_STORAGE_KEY = "cs_submittal_v1";

export type PersistedCustomNode = {
  id: string;
  storeId: string;
  pageNumber: number;
  sourceName: string;
};

export type PersistedCustomSubmittal = {
  templateStoreId: string | null;
  templateName: string | null;
  nodes: PersistedCustomNode[];
};

/** Persist a PDF as the custom workspace template so the next visit hydrates it. */
export async function persistCustomSubmittalFromFile(file: File): Promise<void> {
  const normalized = asPdfFile(file);
  const pageCount = await getPdfPageCount(normalized);
  const storeId = `cs-doc-${crypto.randomUUID()}`;
  await putFile(storeId, normalized);
  const sourceName = normalized.name || "submittal.pdf";
  const payload: PersistedCustomSubmittal = {
    templateStoreId: storeId,
    templateName: sourceName,
    nodes: Array.from({ length: pageCount }, (_, idx) => ({
      id: `${crypto.randomUUID()}-tpl-${idx + 1}`,
      storeId,
      pageNumber: idx + 1,
      sourceName,
    })),
  };
  await writeState(CUSTOM_STORAGE_KEY, JSON.stringify(payload));
}
