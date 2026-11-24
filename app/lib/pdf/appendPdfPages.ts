import { PDFDocument } from "pdf-lib";
import { getPdfBytes } from "./pdfBytes";
import { ensurePdfJsWorker } from "./pdfWorker";

export { ensurePdfJsWorker, ensurePdfWorker } from "./pdfWorker";

type PdfJsDocument = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<{
    getViewport: (params: { scale: number }) => { width: number; height: number };
    render: (params: {
      canvasContext: CanvasRenderingContext2D;
      viewport: { width: number; height: number };
      canvas: HTMLCanvasElement;
    }) => { promise: Promise<void> };
  }>;
  destroy: () => Promise<void>;
};

const libDocCache = new WeakMap<Uint8Array, Promise<PDFDocument>>();
const encryptedCache = new WeakMap<Uint8Array, boolean>();

/** Parse a PDF once per byte buffer. Reused across preview regenerations. */
export async function loadPdfLibDocument(bytes: Uint8Array): Promise<PDFDocument> {
  let pending = libDocCache.get(bytes);
  if (!pending) {
    pending = PDFDocument.load(bytes, { ignoreEncryption: true })
      .then((doc) => {
        encryptedCache.set(bytes, doc.isEncrypted);
        return doc;
      })
      .catch((err) => {
        libDocCache.delete(bytes);
        throw err;
      });
    libDocCache.set(bytes, pending);
  }
  return pending;
}

async function openPdfJsDocument(bytes: Uint8Array): Promise<PdfJsDocument> {
  await ensurePdfJsWorker();
  const { pdfjs } = await import("react-pdf");
  // pdf.js may transfer the buffer; pass a copy.
  const loadingTask = pdfjs.getDocument({ data: bytes.slice() });
  return (await loadingTask.promise) as unknown as PdfJsDocument;
}

async function rasterizePdfJsPage(
  doc: PdfJsDocument,
  pageNumber: number,
  scale = 2,
): Promise<{ jpg: Uint8Array; widthPt: number; heightPt: number }> {
  const page = await doc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser.");

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Failed to encode page image."))),
      "image/jpeg",
      0.92,
    );
  });

  return {
    jpg: new Uint8Array(await blob.arrayBuffer()),
    widthPt: baseViewport.width,
    heightPt: baseViewport.height,
  };
}

async function appendRasterizedPages(
  out: PDFDocument,
  doc: PdfJsDocument,
  pageNumbers1Based: number[],
) {
  for (const pageNumber of pageNumbers1Based) {
    if (pageNumber < 1 || pageNumber > doc.numPages) continue;
    const { jpg, widthPt, heightPt } = await rasterizePdfJsPage(doc, pageNumber);
    const image = await out.embedJpg(jpg);
    const page = out.addPage([widthPt, heightPt]);
    page.drawImage(image, { x: 0, y: 0, width: widthPt, height: heightPt });
  }
}

/**
 * Reuses loaded document handles while assembling a multi-source file
 * (important for encrypted certs that must be rasterized via pdf.js).
 */
export class PdfPageAppender {
  private jsDocs = new WeakMap<Uint8Array, PdfJsDocument>();
  private activeJsDocs = new Set<PdfJsDocument>();

  private async getLibDoc(bytes: Uint8Array) {
    return loadPdfLibDocument(bytes);
  }

  private async getJsDoc(bytes: Uint8Array) {
    let doc = this.jsDocs.get(bytes);
    if (!doc) {
      doc = await openPdfJsDocument(bytes);
      this.jsDocs.set(bytes, doc);
      this.activeJsDocs.add(doc);
    }
    return doc;
  }

  async appendPages(out: PDFDocument, bytes: Uint8Array, pageNumbers1Based?: number[]) {
    const src = await this.getLibDoc(bytes);
    const count = src.getPageCount();
    const pages =
      pageNumbers1Based ?? Array.from({ length: count }, (_, index) => index + 1);
    const valid = pages.filter((n) => n >= 1 && n <= count);
    if (valid.length === 0) return;

    if (encryptedCache.get(bytes)) {
      const jsDoc = await this.getJsDoc(bytes);
      await appendRasterizedPages(out, jsDoc, valid);
      return;
    }

    const copied = await out.copyPages(
      src,
      valid.map((n) => n - 1),
    );
    copied.forEach((page) => out.addPage(page));
  }

  async destroy() {
    for (const doc of this.activeJsDocs) {
      try {
        await doc.destroy();
      } catch {
        // ignore cleanup failures
      }
    }
    this.activeJsDocs.clear();
  }
}

/**
 * Append pages from a source document into `out`.
 *
 * Encrypted files (common for certificates) load in pdf.js thumbnails but
 * pdf-lib's ignoreEncryption copies blank pages — those are rasterized instead.
 */
export async function appendPdfPages(
  out: PDFDocument,
  pdfBytes: Uint8Array,
  pageNumbers1Based?: number[],
) {
  const appender = new PdfPageAppender();
  try {
    await appender.appendPages(out, pdfBytes, pageNumbers1Based);
  } finally {
    await appender.destroy();
  }
}

/** Merge one or more documents, preserving encrypted certificate content. */
export async function mergePdfFiles(files: File[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const appender = new PdfPageAppender();
  try {
    for (const file of files) {
      await appender.appendPages(out, await getPdfBytes(file));
    }
    return out.save();
  } finally {
    await appender.destroy();
  }
}
