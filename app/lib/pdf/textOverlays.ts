import {
  PDFDocument,
  StandardFonts,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  rotateDegrees,
  translate,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { ensurePdfJsWorker } from "./appendPdfPages";
import { compressPdfUnderMaxBytes } from "./compressPdf";

/** PDF-safe font families available without embedding custom files. */
export type OverlayFontId = "helvetica" | "times" | "courier";
export type OverlayTextAlign = "left" | "center" | "right";
export type OverlayKind = "text" | "signature" | "stamp";

export const OVERLAY_FONTS: { id: OverlayFontId; label: string; css: string }[] = [
  { id: "helvetica", label: "Helvetica", css: "Helvetica, Arial, sans-serif" },
  { id: "times", label: "Times", css: '"Times New Roman", Times, serif' },
  { id: "courier", label: "Courier", css: '"Courier New", Courier, monospace' },
];

/** Degrees stepped each time the rotate control is clicked. */
export const OVERLAY_ROTATE_STEP = 15;

export type TextOverlay = {
  id: string;
  /** 1-based page number */
  page: number;
  /** Horizontal position as fraction of page width (0–1, left origin). */
  x: number;
  /** Vertical position as fraction of page height (0–1, top origin). */
  y: number;
  /**
   * Box width as fraction of page width.
   * Background and wrapping use this when set.
   */
  boxW: number;
  /** Box height as fraction of page height. */
  boxH: number;
  text: string;
  /** Font size in PDF points. */
  fontSize: number;
  /** Standard PDF font family. */
  fontFamily?: OverlayFontId;
  /** Hex color, e.g. #102033 */
  color: string;
  /**
   * Optional opaque fill behind the text (hex).
   * Use to cover existing PDF text by matching the page color (often white).
   */
  backgroundColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Horizontal alignment within the overlay box. */
  textAlign?: OverlayTextAlign;
  /** Border thickness in PDF points. 0 / omit = no border. */
  borderWidth?: number;
  /** Hex border color when borderWidth > 0. */
  borderColor?: string;
  /** Defaults to text when omitted. */
  kind?: OverlayKind;
  /**
   * Library asset id for signature/stamp overlays. Prefer this over embedding
   * `imageBase64` in durable overlay JSON (localStorage quota / remount).
   */
  assetId?: string;
  /**
   * Key of the placed-image snapshot (app/lib/imageAssets.ts) for overlays kept in
   * the preview overlay layer. Survives deleting the library asset.
   */
  imageRef?: string;
  /** PNG/JPEG payload for signature & stamp overlays (no data: prefix). */
  imageBase64?: string;
  imageMime?: "image/png" | "image/jpeg";
  /** Optional date line drawn under a signature image. */
  dateText?: string;
  /** Clockwise rotation in degrees around the box center. */
  rotation?: number;
};

export function resolveOverlayKind(overlay: Pick<TextOverlay, "kind">): OverlayKind {
  return overlay.kind ?? "text";
}

export function isImageOverlay(
  overlay: Pick<TextOverlay, "kind" | "imageBase64" | "assetId" | "imageRef">,
): boolean {
  const kind = resolveOverlayKind(overlay);
  return (
    (kind === "signature" || kind === "stamp") &&
    Boolean(overlay.imageBase64 || overlay.assetId || overlay.imageRef)
  );
}

export function overlayHasBurnableContent(overlay: TextOverlay): boolean {
  if (isImageOverlay(overlay)) return true;
  return overlay.text.trim().length > 0;
}

export function normalizeOverlayRotation(degrees: number): number {
  const n = ((degrees % 360) + 360) % 360;
  return n === 0 ? 0 : n;
}

export function resolveOverlayRotation(overlay: Pick<TextOverlay, "rotation">): number {
  return normalizeOverlayRotation(overlay.rotation ?? 0);
}

export function resolveOverlayFontId(overlay: Pick<TextOverlay, "fontFamily">): OverlayFontId {
  return overlay.fontFamily ?? "helvetica";
}

export function resolveOverlayTextAlign(
  overlay: Pick<TextOverlay, "textAlign">,
): OverlayTextAlign {
  if (overlay.textAlign === "center" || overlay.textAlign === "right") {
    return overlay.textAlign;
  }
  return "left";
}

/** Horizontal start of a line within a box for the given alignment. */
export function alignedLineX(
  align: OverlayTextAlign,
  boxLeft: number,
  pad: number,
  innerWidth: number,
  lineWidth: number,
): number {
  if (align === "center") return boxLeft + pad + Math.max(0, (innerWidth - lineWidth) / 2);
  if (align === "right") return boxLeft + pad + Math.max(0, innerWidth - lineWidth);
  return boxLeft + pad;
}

export function overlayFontCss(overlay: Pick<TextOverlay, "fontFamily">): string {
  const id = resolveOverlayFontId(overlay);
  return OVERLAY_FONTS.find((f) => f.id === id)?.css ?? OVERLAY_FONTS[0].css;
}

function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const raw = hex.replace("#", "").trim();
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw.padEnd(6, "0").slice(0, 6);
  return {
    r: Number.parseInt(full.slice(0, 2), 16) / 255,
    g: Number.parseInt(full.slice(2, 4), 16) / 255,
    b: Number.parseInt(full.slice(4, 6), 16) / 255,
  };
}

function overlayLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n");
}

let measureCanvasCtx: CanvasRenderingContext2D | null = null;
let measureDomEl: HTMLSpanElement | null = null;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (measureCanvasCtx) return measureCanvasCtx;
  const canvas = document.createElement("canvas");
  measureCanvasCtx = canvas.getContext("2d");
  return measureCanvasCtx;
}

/** Measure a single line with the same font stack the overlay preview uses. */
function measureLineWidthPx(
  text: string,
  sizePx: number,
  overlay: Pick<TextOverlay, "bold" | "italic" | "fontFamily">,
): number {
  const sample = text || " ";
  if (typeof document !== "undefined") {
    if (!measureDomEl) {
      measureDomEl = document.createElement("span");
      measureDomEl.setAttribute("aria-hidden", "true");
      measureDomEl.style.cssText =
        "position:absolute;left:-99999px;top:0;visibility:hidden;white-space:nowrap;padding:0;margin:0;border:0;";
      document.body.appendChild(measureDomEl);
    }
    measureDomEl.style.font = canvasFontStyle(overlay, sizePx);
    measureDomEl.textContent = sample;
    const w = measureDomEl.getBoundingClientRect().width;
    if (Number.isFinite(w) && w > 0) return w;
  }

  const ctx = getMeasureCtx();
  if (ctx) {
    ctx.font = canvasFontStyle(overlay, sizePx);
    return ctx.measureText(sample).width;
  }
  return sample.length * sizePx * 0.55;
}

/**
 * Size an overlay box to Helvetica text metrics (single- or multi-line).
 * `pageWidth` / `pageHeight` are PDF page size in points.
 */
export function fitOverlayBoxToText(
  overlay: Pick<
    TextOverlay,
    "text" | "fontSize" | "fontFamily" | "bold" | "italic" | "x" | "y"
  >,
  pageWidth: number,
  pageHeight: number,
): { boxW: number; boxH: number } {
  const pw = Math.max(1, pageWidth);
  const ph = Math.max(1, pageHeight);
  const size = Math.max(2, overlay.fontSize);
  const lines = overlayLines(overlay.text || " ").map((l) => l || " ");
  const pad = 1;
  const probe = 100;
  const lineHeight = size * (lines.length > 1 ? 1.25 : 1.05);

  let maxW = size * 0.55;
  for (const line of lines) {
    const measured = measureLineWidthPx(line, probe, overlay) * (size / probe);
    maxW = Math.max(maxW, measured);
  }

  const boxW = Math.min(0.98 - overlay.x, Math.max(0.01, (maxW + pad) / pw));
  const boxH = Math.min(
    0.98 - overlay.y,
    Math.max(0.008, (lines.length * lineHeight + pad) / ph),
  );
  return { boxW, boxH };
}

function pickStandardFont(overlay: TextOverlay): StandardFonts {
  const family = resolveOverlayFontId(overlay);
  const bold = !!overlay.bold;
  const italic = !!overlay.italic;

  if (family === "times") {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (family === "courier") {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (bold && italic) return StandardFonts.HelveticaBoldOblique;
  if (bold) return StandardFonts.HelveticaBold;
  if (italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

function canvasFontStyle(
  overlay: Pick<TextOverlay, "bold" | "italic" | "fontFamily">,
  size: number,
): string {
  const weight = overlay.bold ? "bold" : "normal";
  const style = overlay.italic ? "italic" : "normal";
  return `${style} ${weight} ${size}px ${overlayFontCss(overlay)}`;
}

type PdfJsDoc = {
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

async function openPdfJs(bytes: Uint8Array): Promise<PdfJsDoc> {
  await ensurePdfJsWorker();
  const { pdfjs } = await import("react-pdf");
  const task = pdfjs.getDocument({ data: bytes.slice() });
  return (await task.promise) as unknown as PdfJsDoc;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function loadHtmlImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode overlay image."));
    img.src = dataUrl;
  });
}

/** Image occupies most of the box; optional date uses a bottom strip. */
function imageLayout(overlay: TextOverlay, boxW: number, boxH: number) {
  const hasDate =
    resolveOverlayKind(overlay) === "signature" && Boolean(overlay.dateText?.trim());
  const dateStrip = hasDate ? Math.min(boxH * 0.28, Math.max(14, overlay.fontSize * 1.4)) : 0;
  return {
    hasDate,
    dateStrip,
    imageH: Math.max(1, boxH - dateStrip),
    imageW: boxW,
  };
}

function drawOverlaysOnCanvas(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  overlays: TextOverlay[],
  scale: number,
  imageMap: Map<string, HTMLImageElement>,
) {
  for (const overlay of overlays) {
    const x = overlay.x * canvasWidth;
    const y = overlay.y * canvasHeight;
    const boxW = overlay.boxW * canvasWidth;
    const boxH = overlay.boxH * canvasHeight;
    const rotation = resolveOverlayRotation(overlay);
    const cx = x + boxW / 2;
    const cy = y + boxH / 2;

    ctx.save();
    if (rotation !== 0) {
      ctx.translate(cx, cy);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    if (isImageOverlay(overlay) && overlay.imageBase64) {
      const img = imageMap.get(overlay.id);
      if (!img) {
        ctx.restore();
        continue;
      }
      const layout = imageLayout(overlay, boxW, boxH);
      ctx.drawImage(img, x, y, layout.imageW, layout.imageH);
      if (layout.hasDate && overlay.dateText) {
        const size = Math.max(2, overlay.fontSize * scale);
        ctx.font = `normal ${size}px Helvetica, Arial, sans-serif`;
        ctx.fillStyle = overlay.color || "#102033";
        ctx.textBaseline = "top";
        ctx.textAlign = "center";
        const dateY = y + layout.imageH + Math.max(2, size * 0.15);
        ctx.fillText(overlay.dateText.trim(), x + boxW / 2, dateY, boxW);
        ctx.textAlign = "start";
      }
      ctx.restore();
      continue;
    }

    const text = overlay.text.trimEnd();
    if (!text.trim()) {
      ctx.restore();
      continue;
    }
    const size = Math.max(2, overlay.fontSize * scale);
    const lines = overlayLines(text).map((l) => l || " ");
    const lineHeight = size * (lines.length > 1 ? 1.25 : 1.05);
    const pad = 0;

    ctx.font = canvasFontStyle(overlay, size);
    const measuredW = Math.max(
      8,
      ...lines.map((line) => ctx.measureText(line).width + 1),
    );
    const drawW = Math.max(boxW, measuredW + pad * 2);
    const drawH = Math.max(boxH, lines.length * lineHeight + pad * 2);

    if (overlay.backgroundColor) {
      ctx.fillStyle = overlay.backgroundColor;
      ctx.fillRect(x, y, drawW, drawH);
    }

    const borderW = overlay.borderWidth ?? 0;
    if (borderW > 0) {
      ctx.strokeStyle = overlay.borderColor || "#102033";
      ctx.lineWidth = Math.max(1, borderW * scale);
      ctx.strokeRect(
        x + ctx.lineWidth / 2,
        y + ctx.lineWidth / 2,
        drawW - ctx.lineWidth,
        drawH - ctx.lineWidth,
      );
    }

    ctx.textBaseline = "top";
    ctx.fillStyle = overlay.color || "#102033";
    const align = resolveOverlayTextAlign(overlay);

    lines.forEach((line, i) => {
      const ly = y + pad + i * lineHeight;
      if (ly > y + drawH) return;
      const lineW = ctx.measureText(line).width;
      const lx = alignedLineX(align, x, pad, Math.max(0, drawW - pad * 2), lineW);
      ctx.fillText(line, lx, ly);
      if (overlay.underline) {
        ctx.strokeStyle = overlay.color || "#102033";
        ctx.lineWidth = Math.max(1, size * 0.06);
        ctx.beginPath();
        ctx.moveTo(lx, ly + size + 1);
        ctx.lineTo(lx + lineW, ly + size + 1);
        ctx.stroke();
      }
    });
    ctx.restore();
  }
}

async function drawOverlayOnPage(
  page: PDFPage,
  overlay: TextOverlay,
  font: PDFFont | null,
  pdfDoc: PDFDocument,
) {
  const { width, height } = page.getSize();
  const boxW = overlay.boxW * width;
  const boxH = overlay.boxH * height;
  const originX = overlay.x * width;
  const topY = height - overlay.y * height;
  const rotation = resolveOverlayRotation(overlay);
  const centerX = originX + boxW / 2;
  const centerY = topY - boxH / 2;

  if (rotation !== 0) {
    // PDF rotate is counter-clockwise; UI rotation is clockwise (CSS).
    page.pushOperators(
      pushGraphicsState(),
      translate(centerX, centerY),
      rotateDegrees(-rotation),
      translate(-centerX, -centerY),
    );
  }

  try {
    if (isImageOverlay(overlay) && overlay.imageBase64) {
      const bytes = base64ToBytes(overlay.imageBase64);
      let image;
      try {
        image =
          overlay.imageMime === "image/jpeg"
            ? await pdfDoc.embedJpg(bytes)
            : await pdfDoc.embedPng(bytes);
      } catch (err) {
        // Fall back: some PNGs (palette, odd color types) fail embed — rasterize via canvas.
        if (overlay.imageMime === "image/jpeg") throw err;
        const htmlImage = await loadHtmlImage(
          `data:image/png;base64,${overlay.imageBase64}`,
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, htmlImage.naturalWidth || htmlImage.width);
        canvas.height = Math.max(1, htmlImage.naturalHeight || htmlImage.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw err;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(htmlImage, 0, 0);
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (result) =>
              result ? resolve(result) : reject(new Error("Failed to re-encode signature PNG.")),
            "image/png",
          );
        });
        image = await pdfDoc.embedPng(new Uint8Array(await blob.arrayBuffer()));
      }
      const layout = imageLayout(overlay, boxW, boxH);
      const imageBottom = topY - layout.imageH;
      page.drawImage(image, {
        x: originX,
        y: imageBottom,
        width: layout.imageW,
        height: layout.imageH,
      });
      if (layout.hasDate && overlay.dateText && font) {
        const size = Math.max(2, overlay.fontSize);
        const { r, g, b } = hexToRgb01(overlay.color || "#102033");
        const label = overlay.dateText.trim();
        const textW = font.widthOfTextAtSize(label, size);
        const textX = originX + Math.max(0, (boxW - textW) / 2);
        const dateBaseline = imageBottom - Math.max(2, size * 0.2) - size;
        page.drawText(label, {
          x: textX,
          y: Math.max(0, dateBaseline),
          size,
          font,
          color: rgb(r, g, b),
        });
      }
      return;
    }

    if (!font) return;
    const size = Math.max(2, overlay.fontSize);
    const lines = overlayLines(overlay.text).map((l) => l || " ");
    const lineHeight = size * (lines.length > 1 ? 1.25 : 1.05);
    const pad = 0;
    const measuredW = Math.max(
      8,
      ...lines.map((line) => font.widthOfTextAtSize(line, size) + 1),
    );
    const drawW = Math.max(boxW, measuredW + pad * 2);
    const drawH = Math.max(boxH, lines.length * lineHeight + pad * 2);
    const textX = originX;
    const textTop = topY;
    const borderW = overlay.borderWidth ?? 0;

    if (overlay.backgroundColor || borderW > 0) {
      const bg = overlay.backgroundColor ? hexToRgb01(overlay.backgroundColor) : null;
      const bc = borderW > 0 ? hexToRgb01(overlay.borderColor || "#102033") : null;
      page.drawRectangle({
        x: textX,
        y: textTop - drawH,
        width: drawW,
        height: drawH,
        ...(bg ? { color: rgb(bg.r, bg.g, bg.b) } : {}),
        ...(bc
          ? { borderColor: rgb(bc.r, bc.g, bc.b), borderWidth: borderW }
          : {}),
      });
    }

    const { r, g, b } = hexToRgb01(overlay.color);
    const color = rgb(r, g, b);
    const align = resolveOverlayTextAlign(overlay);
    const innerW = Math.max(0, drawW - pad * 2);
    lines.forEach((line, i) => {
      const baseline = textTop - pad - size - i * lineHeight;
      if (baseline < textTop - drawH) return;
      const lineW = font.widthOfTextAtSize(line || " ", size);
      const lineX = alignedLineX(align, textX, pad, innerW, lineW);
      page.drawText(line, {
        x: lineX,
        y: baseline,
        size,
        font,
        color,
      });
      if (overlay.underline) {
        page.drawLine({
          start: { x: lineX, y: baseline - 1 },
          end: { x: lineX + lineW, y: baseline - 1 },
          thickness: Math.max(0.6, size * 0.05),
          color,
        });
      }
    });
  } finally {
    if (rotation !== 0) {
      page.pushOperators(popGraphicsState());
    }
  }
}

/**
 * Burns text overlays into a PDF.
 * Non-encrypted: draws with pdf-lib.
 * Encrypted: rasterizes affected pages (pdf.js) so content is preserved.
 * Always tries to keep the result at or under 10 MB.
 */
export async function applyTextOverlaysToPdf(
  file: File,
  overlays: TextOverlay[],
  opts: {
    /**
     * Re-encode to stay under 10 MB (rasterizes big files). On by default for
     * saved/exported files; the live preview turns it off so it never degrades.
     */
    compress?: boolean;
  } = {},
): Promise<{ file: File; stillOverLimit: boolean }> {
  const usable = overlays.filter(overlayHasBurnableContent);
  for (const overlay of usable) {
    // A stamp/signature whose image bytes are missing would burn as an empty box.
    // Fail loudly instead of silently dropping it from the document.
    if (isImageOverlay(overlay) && !overlay.imageBase64) {
      throw new Error(
        "A stamp or signature image could not be loaded, so the document was not changed. Please try again.",
      );
    }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pageCount = src.getPageCount();

  let edited: File = file;

  if (usable.length > 0) {
    if (!src.isEncrypted) {
      const fontCache = new Map<StandardFonts, PDFFont>();
      async function fontFor(overlay: TextOverlay) {
        const key = pickStandardFont(overlay);
        let font = fontCache.get(key);
        if (!font) {
          font = await src.embedFont(key);
          fontCache.set(key, font);
        }
        return font;
      }

      const dateFont = await src.embedFont(StandardFonts.Helvetica);

      for (const overlay of usable) {
        if (overlay.page < 1 || overlay.page > pageCount) continue;
        const page = src.getPage(overlay.page - 1);
        if (isImageOverlay(overlay)) {
          await drawOverlayOnPage(page, overlay, dateFont, src);
        } else {
          await drawOverlayOnPage(page, overlay, await fontFor(overlay), src);
        }
      }
      const saved = await src.save({ useObjectStreams: true });
      const buf = saved.buffer.slice(
        saved.byteOffset,
        saved.byteOffset + saved.byteLength,
      ) as ArrayBuffer;
      edited = new File([buf], file.name || "edited.pdf", {
        type: "application/pdf",
        lastModified: Date.now(),
      });
    } else {
      // Encrypted PDFs: rebuild via rasterization so existing content stays visible.
      const jsDoc = await openPdfJs(bytes);
      try {
        const out = await PDFDocument.create();
        const scale = 2;
        const byPage = new Map<number, TextOverlay[]>();
        for (const overlay of usable) {
          const list = byPage.get(overlay.page) ?? [];
          list.push(overlay);
          byPage.set(overlay.page, list);
        }

        const imageMap = new Map<string, HTMLImageElement>();
        for (const overlay of usable) {
          if (!isImageOverlay(overlay) || !overlay.imageBase64) continue;
          const mime = overlay.imageMime ?? "image/png";
          imageMap.set(
            overlay.id,
            await loadHtmlImage(`data:${mime};base64,${overlay.imageBase64}`),
          );
        }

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
          const pageOverlays = byPage.get(pageNumber) ?? [];
          if (pageOverlays.length > 0) {
            drawOverlaysOnCanvas(
              ctx,
              canvas.width,
              canvas.height,
              pageOverlays,
              scale,
              imageMap,
            );
          }

          const blob = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(
              (result) =>
                result ? resolve(result) : reject(new Error("Failed to encode page.")),
              "image/jpeg",
              0.92,
            );
          });
          const jpg = new Uint8Array(await blob.arrayBuffer());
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
        const buf = saved.buffer.slice(
          saved.byteOffset,
          saved.byteOffset + saved.byteLength,
        ) as ArrayBuffer;
        edited = new File([buf], file.name || "edited.pdf", {
          type: "application/pdf",
          lastModified: Date.now(),
        });
      } finally {
        await jsDoc.destroy();
      }
    }
  }

  if (opts.compress === false) {
    return { file: edited, stillOverLimit: false };
  }
  const compressed = await compressPdfUnderMaxBytes(edited);
  return {
    file: compressed.file,
    stillOverLimit: compressed.stillOverLimit,
  };
}
