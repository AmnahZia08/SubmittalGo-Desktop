import { PDFDocument } from "pdf-lib";
import { isPdfFile } from "../companyDocuments";
import { mergePdfFiles, loadPdfLibDocument, PdfPageAppender } from "./appendPdfPages";
import { getPdfBytes } from "./pdfBytes";

const pageCountCache = new WeakMap<Blob, Promise<number>>();

/** Normalize to application/pdf so IndexedDB-restored files (empty type) still merge. */
export function asPdfFile(file: File): File {
  if (file.type === "application/pdf") return file;
  return new File([file], file.name || "document.pdf", {
    type: "application/pdf",
    lastModified: file.lastModified || Date.now(),
  });
}

export async function getPdfPageCount(file: Blob): Promise<number> {
  let cached = pageCountCache.get(file);
  if (!cached) {
    cached = (async () => {
      const bytes = await getPdfBytes(file);
      const doc = await loadPdfLibDocument(bytes);
      return doc.getPageCount();
    })().catch((err) => {
      pageCountCache.delete(file);
      throw err;
    });
    pageCountCache.set(file, cached);
  }
  return cached;
}

/** Drop 1-based pages from a PDF. Returns null when no pages remain. */
export async function removePdfPages(
  file: File,
  pagesToRemove1Based: number[],
): Promise<File | null> {
  const bytes = await getPdfBytes(file);
  const src = await loadPdfLibDocument(bytes);
  const remove = new Set(pagesToRemove1Based.filter((n) => n >= 1));
  const keep = Array.from({ length: src.getPageCount() }, (_, index) => index + 1).filter(
    (page) => !remove.has(page),
  );
  if (keep.length === 0) return null;
  if (keep.length === src.getPageCount()) return asPdfFile(file);

  const out = await PDFDocument.create();
  const appender = new PdfPageAppender();
  try {
    await appender.appendPages(out, bytes, keep);
    const saved = await out.save();
    const buf = saved.buffer.slice(
      saved.byteOffset,
      saved.byteOffset + saved.byteLength,
    ) as ArrayBuffer;
    return new File([buf], file.name || "document.pdf", {
      type: "application/pdf",
      lastModified: Date.now(),
    });
  } finally {
    await appender.destroy();
  }
}

export async function mergeSelectedFiles(files: FileList | File[]): Promise<File | null> {
  const pdfs = Array.from(files).filter(isPdfFile).map(asPdfFile);
  if (pdfs.length === 0) return null;
  if (pdfs.length === 1) return pdfs[0] ?? null;

  const mergedBytes = await mergePdfFiles(pdfs);
  const mergedBuf = mergedBytes.buffer.slice(
    mergedBytes.byteOffset,
    mergedBytes.byteOffset + mergedBytes.byteLength,
  ) as ArrayBuffer;
  const baseName = pdfs[0]?.name?.replace(/\.pdf$/i, "") || "merged";
  return new File([mergedBuf], `${baseName}-merged-${pdfs.length}.pdf`, {
    type: "application/pdf",
    lastModified: Date.now(),
  });
}
