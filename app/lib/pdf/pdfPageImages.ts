/**
 * Page images for thumbnails and previews.
 *
 * The old approach gave every thumbnail its own react-pdf <Document> (a full
 * pdf.js copy of the file) and kept a live <canvas> per page. A 40-page file in
 * Custom meant ~80 parsed copies and ~80 GPU canvases; on Windows Chromium then
 * runs out of graphics memory: canvases turn black, the GPU process restarts
 * (the whole window flickers) and loads fail ("Preview unavailable").
 *
 * Now:
 *  - one pdf.js document per File, shared by every thumbnail/preview of it;
 *  - each page is drawn once per size into a temporary canvas, encoded to a
 *    small image, and the canvas is released immediately — the page shows a
 *    plain <img> (no long-lived canvases);
 *  - at most MAX_CONCURRENT_RENDERS pages draw at the same time.
 * Documents and their images are freed a while after the last user lets go.
 */
import { ensurePdfJsWorker } from "./pdfWorker";
import { getPdfBytes } from "./pdfBytes";

type PdfJsPage = {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    canvas: HTMLCanvasElement;
  }) => { promise: Promise<void> };
  cleanup?: () => void;
};

type PdfJsDocument = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfJsPage>;
  destroy: () => Promise<void>;
};

export type PageImage = {
  url: string;
  /** Page width / height in PDF points (for layout before the image loads). */
  aspect: number;
};

type DocEntry = {
  doc: Promise<PdfJsDocument>;
  refs: number;
  images: Map<string, Promise<PageImage>>;
  releaseTimer: ReturnType<typeof setTimeout> | null;
};

const MAX_CONCURRENT_RENDERS = 2;
const RELEASE_DELAY_MS = 30_000;
const MAX_DEVICE_PIXEL_RATIO = 2;

const docs = new Map<Blob, DocEntry>();

/* ------------------------------------------------------------ render queue */

let active = 0;
const waiting: Array<() => void> = [];

async function withRenderSlot<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT_RENDERS) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await task();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

/* --------------------------------------------------------------- documents */

async function openDocument(blob: Blob): Promise<PdfJsDocument> {
  await ensurePdfJsWorker();
  const { pdfjs } = await import("react-pdf");
  // pdf.js takes ownership of (detaches) the buffer it is given — pass a copy.
  const bytes = (await getPdfBytes(blob)).slice();
  const task = pdfjs.getDocument({ data: bytes });
  return (await task.promise) as unknown as PdfJsDocument;
}

function entryFor(blob: Blob): DocEntry {
  let entry = docs.get(blob);
  if (!entry) {
    const created: DocEntry = {
      doc: openDocument(blob),
      refs: 0,
      images: new Map(),
      releaseTimer: null,
    };
    // A failed open must not be cached forever: drop it so a retry reopens.
    created.doc.catch(() => {
      if (docs.get(blob) === created) disposeEntry(blob, created);
    });
    docs.set(blob, created);
    entry = created;
    scheduleRelease(blob, created);
  }
  return entry;
}

function disposeEntry(blob: Blob, entry: DocEntry) {
  if (entry.releaseTimer) clearTimeout(entry.releaseTimer);
  docs.delete(blob);
  for (const image of entry.images.values()) {
    void image.then((img) => URL.revokeObjectURL(img.url)).catch(() => undefined);
  }
  entry.images.clear();
  void entry.doc.then((doc) => doc.destroy()).catch(() => undefined);
}

function scheduleRelease(blob: Blob, entry: DocEntry) {
  if (entry.releaseTimer) clearTimeout(entry.releaseTimer);
  entry.releaseTimer = setTimeout(() => {
    if (entry.refs > 0 || docs.get(blob) !== entry) return;
    disposeEntry(blob, entry);
  }, RELEASE_DELAY_MS);
}

/** Keep a file's document and images alive while it is shown. Returns release. */
export function retainPdfDocument(blob: Blob): () => void {
  const entry = entryFor(blob);
  entry.refs += 1;
  if (entry.releaseTimer) {
    clearTimeout(entry.releaseTimer);
    entry.releaseTimer = null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.refs -= 1;
    if (entry.refs <= 0) scheduleRelease(blob, entry);
  };
}

/** Page count of a file (shares the document with thumbnails). */
export async function getPdfPageCountShared(blob: Blob): Promise<number> {
  return (await entryFor(blob).doc).numPages;
}

/* ------------------------------------------------------------- page images */

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Could not encode page."))),
      "image/png",
    );
  });
}

async function drawPage(
  entry: DocEntry,
  pageNumber: number,
  pixelWidth: number,
): Promise<PageImage> {
  const doc = await entry.doc;
  if (pageNumber < 1 || pageNumber > doc.numPages) {
    throw new Error(`Page ${pageNumber} does not exist.`);
  }
  return withRenderSlot(async () => {
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = pixelWidth / Math.max(1, base.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is not available.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const image = await canvasToBlob(canvas);
      return {
        url: URL.createObjectURL(image),
        aspect: base.width / Math.max(1, base.height),
      };
    } finally {
      // Release the drawing surface right away (GPU memory on Windows).
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup?.();
    }
  });
}

/**
 * Image of one page at a CSS width (rendered for the screen's pixel density).
 * Cached per file, page and size; concurrent requests share one render.
 */
export function getPdfPageImage(
  blob: Blob,
  pageNumber: number,
  cssWidth: number,
): Promise<PageImage> {
  const dpr =
    typeof window !== "undefined"
      ? Math.min(MAX_DEVICE_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1))
      : 1;
  const pixelWidth = Math.max(16, Math.round(cssWidth * dpr));
  const entry = entryFor(blob);
  const key = `${pageNumber}@${pixelWidth}`;
  let image = entry.images.get(key);
  if (!image) {
    image = drawPage(entry, pageNumber, pixelWidth);
    // Do not cache failures — a later request retries.
    image.catch(() => {
      if (entry.images.get(key) === image) entry.images.delete(key);
    });
    entry.images.set(key, image);
  }
  return image;
}

/** Test helper. */
export function resetPdfPageImagesForTests() {
  for (const [blob, entry] of docs) disposeEntry(blob, entry);
  docs.clear();
  active = 0;
  waiting.length = 0;
}
