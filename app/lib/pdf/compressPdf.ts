import { PDFDocument } from "pdf-lib";
import { ensurePdfJsWorker } from "./appendPdfPages";

/** Hard cap for generated / saved PDFs (10 MB). */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

type PdfJsPage = {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    canvas: HTMLCanvasElement;
  }) => { promise: Promise<void> };
};

type PdfJsDoc = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfJsPage>;
  destroy: () => Promise<void>;
};

/** Progressive quality/scale steps — stop at the first result under the limit. */
const COMPRESS_STEPS: { scale: number; quality: number }[] = [
  { scale: 1.5, quality: 0.85 },
  { scale: 1.25, quality: 0.7 },
  { scale: 1.0, quality: 0.55 },
  { scale: 1.0, quality: 0.45 },
  { scale: 0.85, quality: 0.4 },
  { scale: 0.75, quality: 0.35 },
  { scale: 0.6, quality: 0.3 },
  { scale: 0.5, quality: 0.25 },
  { scale: 0.4, quality: 0.2 },
  { scale: 0.3, quality: 0.15 },
];

export type CompressPdfResult = {
  file: File;
  /** True when pages were re-encoded as JPEG. */
  compressed: boolean;
  /** True when still above maxBytes after the lowest step. */
  stillOverLimit: boolean;
};

async function openPdfJs(bytes: Uint8Array): Promise<PdfJsDoc> {
  await ensurePdfJsWorker();
  const { pdfjs } = await import("react-pdf");
  const task = pdfjs.getDocument({ data: bytes.slice() });
  return (await task.promise) as unknown as PdfJsDoc;
}

function toPdfFile(bytes: Uint8Array, name: string): File {
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return new File([buf], name || "document.pdf", {
    type: "application/pdf",
    lastModified: Date.now(),
  });
}

async function canvasToJpeg(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) =>
        result ? resolve(result) : reject(new Error("Failed to encode page image.")),
      "image/jpeg",
      quality,
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Rebuild a PDF as JPEG page images at the given render scale / quality.
 */
async function rasterizePdfToJpegFile(
  source: File,
  scale: number,
  quality: number,
): Promise<File> {
  const bytes = new Uint8Array(await source.arrayBuffer());
  const jsDoc = await openPdfJs(bytes);
  try {
    const out = await PDFDocument.create();
    for (let pageNumber = 1; pageNumber <= jsDoc.numPages; pageNumber++) {
      const page = await jsDoc.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is not available.");

      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const jpg = await canvasToJpeg(canvas, quality);
      const image = await out.embedJpg(jpg);
      const outPage = out.addPage([baseViewport.width, baseViewport.height]);
      outPage.drawImage(image, {
        x: 0,
        y: 0,
        width: baseViewport.width,
        height: baseViewport.height,
      });
    }
    const saved = await out.save({ useObjectStreams: true });
    return toPdfFile(saved, source.name);
  } finally {
    await jsDoc.destroy();
  }
}

/**
 * If `file` exceeds `maxBytes`, re-encode pages as JPEG with decreasing
 * quality/scale until under the limit (or the lowest step is reached).
 */
export async function compressPdfUnderMaxBytes(
  file: File,
  maxBytes = MAX_PDF_BYTES,
): Promise<CompressPdfResult> {
  if (file.size <= maxBytes) {
    return { file, compressed: false, stillOverLimit: false };
  }

  let best: File = file;
  for (const step of COMPRESS_STEPS) {
    const next = await rasterizePdfToJpegFile(file, step.scale, step.quality);
    if (next.size < best.size) best = next;
    if (next.size <= maxBytes) {
      return { file: next, compressed: true, stillOverLimit: false };
    }
  }

  // Last resort: keep stepping down until under the cap or floors are hit.
  let scale = 0.28;
  let quality = 0.12;
  while (best.size > maxBytes && (scale > 0.18 || quality > 0.08)) {
    const next = await rasterizePdfToJpegFile(file, scale, quality);
    if (next.size < best.size) best = next;
    if (next.size <= maxBytes) {
      return { file: next, compressed: true, stillOverLimit: false };
    }
    if (quality > 0.08) quality = Math.max(0.08, quality - 0.02);
    else scale = Math.max(0.18, scale - 0.02);
  }

  return {
    file: best,
    compressed: best !== file,
    stillOverLimit: best.size > maxBytes,
  };
}
