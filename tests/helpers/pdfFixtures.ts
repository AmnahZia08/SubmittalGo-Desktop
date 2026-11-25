import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/** Build a simple multi-page PDF File for tests. */
export async function makePdfFile(
  pageCount = 1,
  name = "fixture.pdf",
  opts?: { label?: string; emptyType?: boolean },
): Promise<File> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(opts?.label ?? `Page ${i + 1}`, {
      x: 50,
      y: 700,
      size: 18,
      font,
      color: rgb(0.1, 0.2, 0.3),
    });
  }
  const bytes = await doc.save();
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return new File([buf], name, {
    type: opts?.emptyType ? "" : "application/pdf",
    lastModified: Date.now(),
  });
}

export async function pdfPageCount(file: File): Promise<number> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await PDFDocument.load(bytes);
  return doc.getPageCount();
}

/** Tiny 1×1 PNG as base64 (no data: prefix). */
export const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
