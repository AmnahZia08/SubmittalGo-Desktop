import { ensurePdfJsWorker } from "./appendPdfPages";
import { getPdfBytes } from "./pdfBytes";
import { fitOverlayBoxToText, type OverlayFontId, type TextOverlay } from "./textOverlays";

/** Positioned text run from pdf.js, in overlay-normalized coords (top-left, 0–1). */
export type PdfTextHit = {
  id: string;
  text: string;
  x: number;
  y: number;
  boxW: number;
  boxH: number;
  /** Estimated size in PDF points. */
  fontSize: number;
  fontName: string;
};

type PdfJsTextItem = {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
};

type PdfJsViewport = {
  width: number;
  height: number;
  convertToViewportPoint: (x: number, y: number) => [number, number];
};

type PdfJsPage = {
  getViewport: (params: { scale: number }) => PdfJsViewport;
  getTextContent: () => Promise<{ items: unknown[] }>;
};

type PdfJsDoc = {
  getPage: (pageNumber: number) => Promise<PdfJsPage>;
  destroy: () => Promise<void>;
};

const MIN_BOX_W = 0.01;
const MIN_BOX_H = 0.008;
const PAD_X = 0.001;
/** Nudge overlay text down so the cover sits on the original glyphs (~2pt ≈ 1–2px on preview). */
const TEXT_Y_NUDGE_PTS = 2;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function estimateFontSize(transform: number[]): number {
  // Text matrix: [scaleX, skewY, skewX, scaleY, e, f]
  const fromCols = Math.hypot(transform[2] ?? 0, transform[3] ?? 0);
  const fromRows = Math.hypot(transform[0] ?? 0, transform[1] ?? 0);
  const size = Math.max(fromCols, fromRows);
  if (!Number.isFinite(size) || size <= 0) return 12;
  return Math.min(200, Math.max(2, Math.round(size * 10) / 10));
}

/**
 * Extract selectable text runs for one page.
 * Coordinates match TextOverlay: fractions of page size, origin top-left.
 */
export async function extractPageTextHits(
  file: File,
  pageNumber: number,
): Promise<{ hits: PdfTextHit[]; pageWidth: number; pageHeight: number }> {
  if (pageNumber < 1) return { hits: [], pageWidth: 612, pageHeight: 792 };

  await ensurePdfJsWorker();
  const { pdfjs } = await import("react-pdf");
  const bytes = await getPdfBytes(file);
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = (await task.promise) as unknown as PdfJsDoc;

  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const hits: PdfTextHit[] = [];

    content.items.forEach((raw, index) => {
      const item = raw as PdfJsTextItem;
      const text = (item.str ?? "").replace(/\u0000/g, "");
      if (!text.trim() || !item.transform || item.transform.length < 6) return;

      const fontSize = estimateFontSize(item.transform);
      const pdfX = item.transform[4] ?? 0;
      const pdfY = item.transform[5] ?? 0;
      // item.width/height are in the same PDF user-space units as transform[4]/[5].
      const advance = Math.max(item.width ?? 0, fontSize * 0.35);
      // Ascent-ish height: full fontSize overestimates and sits the box too high.
      const glyphH =
        item.height && item.height > 1 ? item.height : fontSize * 0.75;

      // Map PDF bottom-left space → viewport top-left (matches react-pdf canvas).
      const [vx, vyBaseline] = viewport.convertToViewportPoint(pdfX, pdfY);
      const [, vyTop] = viewport.convertToViewportPoint(pdfX, pdfY + glyphH);
      const top = Math.min(vyBaseline, vyTop);
      const bottom = Math.max(vyBaseline, vyTop);
      // Width also needs viewport scale (scale=1 → identity, but rotation-safe).
      const [vxRight] = viewport.convertToViewportPoint(pdfX + advance, pdfY);

      const x = clamp01(vx / viewport.width);
      const y = clamp01(top / viewport.height);
      const boxW = Math.max(MIN_BOX_W, Math.abs(vxRight - vx) / viewport.width);
      const boxH = Math.max(MIN_BOX_H, Math.abs(bottom - top) / viewport.height);

      hits.push({
        id: `t-${pageNumber}-${index}`,
        text,
        x,
        y,
        boxW: Math.min(boxW, 1 - x),
        boxH: Math.min(boxH, 1 - y),
        fontSize,
        fontName: item.fontName ?? "",
      });
    });

    return {
      hits,
      pageWidth: viewport.width,
      pageHeight: viewport.height,
    };
  } finally {
    await doc.destroy();
  }
}

/** Smallest-area hit containing the point, if any. */
export function hitTestText(
  hits: PdfTextHit[],
  x: number,
  y: number,
): PdfTextHit | null {
  let best: PdfTextHit | null = null;
  let bestArea = Number.POSITIVE_INFINITY;

  for (const hit of hits) {
    if (x < hit.x || x > hit.x + hit.boxW || y < hit.y || y > hit.y + hit.boxH) {
      continue;
    }
    const area = hit.boxW * hit.boxH;
    if (area < bestArea) {
      best = hit;
      bestArea = area;
    }
  }
  return best;
}

type LinePart = {
  x: number;
  boxW: number;
  boxH: number;
  text: string;
};

/**
 * Rebuild a line of PDF text items. pdf.js often omits space glyphs and splits
 * words into separate runs — insert a space when the gap looks like word spacing.
 */
function joinLineParts(parts: LinePart[]): string {
  if (parts.length === 0) return "";
  let out = parts[0].text;
  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1];
    const cur = parts[i];
    const gap = cur.x - (prev.x + prev.boxW);
    const em = Math.max(prev.boxH, cur.boxH, MIN_BOX_H);
    // ~0.12em catches typical word gaps; tighter gaps are letter/word kerning.
    const needsSpace =
      !/\s$/.test(out) && !/^\s/.test(cur.text) && gap > em * 0.12;
    out += (needsSpace ? " " : "") + cur.text;
  }
  return out;
}

/**
 * Grow a hit to include neighboring runs on the same line (PDFs often split words).
 * Bridges word gaps, double spaces, and " - " padding; stops at wide table gutters.
 */
export function expandHitToLineRun(hits: PdfTextHit[], seed: PdfTextHit): PdfTextHit {
  const midY = seed.y + seed.boxH / 2;
  const yTol = Math.max(0.006, seed.boxH * 0.45);
  // Split only on wide gaps (table columns). Keep double spaces / dash padding together.
  const cellBreakTol = Math.max(0.028, seed.boxH * 1.85);

  const band = hits
    .filter((h) => Math.abs(h.y + h.boxH / 2 - midY) <= yTol)
    .sort((a, b) => a.x - b.x);

  if (band.length === 0) return seed;

  // Cluster the band by large horizontal gutters (cells / columns).
  const clusters: PdfTextHit[][] = [];
  let current: PdfTextHit[] = [];
  for (const h of band) {
    if (current.length === 0) {
      current.push(h);
      continue;
    }
    const prev = current[current.length - 1];
    const gap = h.x - (prev.x + prev.boxW);
    if (gap > cellBreakTol) {
      clusters.push(current);
      current = [h];
    } else {
      current.push(h);
    }
  }
  if (current.length > 0) clusters.push(current);

  const seedMidX = seed.x + seed.boxW / 2;
  let cluster =
    clusters.find((c) =>
      c.some(
        (h) =>
          h.id === seed.id ||
          (seedMidX >= h.x - 0.001 && seedMidX <= h.x + h.boxW + 0.001),
      ),
    ) ?? null;
  if (!cluster) {
    // Nearest cluster by x distance.
    let best = clusters[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const c of clusters) {
      const left = c[0].x;
      const right = c[c.length - 1].x + c[c.length - 1].boxW;
      const dist =
        seedMidX < left ? left - seedMidX : seedMidX > right ? seedMidX - right : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    cluster = best;
  }

  const parts: LinePart[] = cluster.map((h) => ({
    x: h.x,
    boxW: h.boxW,
    boxH: h.boxH,
    text: h.text,
  }));
  parts.sort((a, b) => a.x - b.x);

  const left = parts[0].x;
  const right = parts[parts.length - 1].x + parts[parts.length - 1].boxW;
  const top = Math.min(...cluster.map((h) => h.y));
  const bottom = Math.max(...cluster.map((h) => h.y + h.boxH));
  const fontSize = Math.max(...cluster.map((h) => h.fontSize));

  return {
    id: seed.id,
    text: joinLineParts(parts),
    x: left,
    y: top,
    boxW: Math.max(MIN_BOX_W, right - left),
    boxH: Math.max(MIN_BOX_H, bottom - top),
    fontSize,
    fontName: seed.fontName,
  };
}

/** True when other text sits on the same row outside this run (table-like). */
function hasSameRowNeighbors(hits: PdfTextHit[], line: PdfTextHit): boolean {
  const midY = line.y + line.boxH / 2;
  const yTol = Math.max(0.006, line.boxH * 0.45);
  const gutter = Math.max(0.008, line.boxH * 0.5);
  for (const h of hits) {
    if (Math.abs(h.y + h.boxH / 2 - midY) > yTol) continue;
    if (h.x >= line.x + line.boxW + gutter) return true;
    if (h.x + h.boxW <= line.x - gutter) return true;
  }
  return false;
}

/** Cluster page hits into full visual lines (top → bottom, then left → right). */
function collectLineBlocks(hits: PdfTextHit[]): PdfTextHit[] {
  const claimed = new Set<string>();
  const lines: PdfTextHit[] = [];
  const sorted = [...hits].sort((a, b) => a.y - b.y || a.x - b.x);

  for (const h of sorted) {
    if (claimed.has(h.id)) continue;
    const line = expandHitToLineRun(hits, h);
    lines.push(line);

    const midY = line.y + line.boxH / 2;
    const yTol = Math.max(0.006, line.boxH * 0.45);
    for (const hh of hits) {
      if (claimed.has(hh.id)) continue;
      const mid = hh.y + hh.boxH / 2;
      if (Math.abs(mid - midY) > yTol) continue;
      if (hh.x + hh.boxW < line.x - 0.01) continue;
      if (hh.x > line.x + line.boxW + 0.01) continue;
      claimed.add(hh.id);
    }
    claimed.add(h.id);
  }

  return lines.sort((a, b) => a.y - b.y || a.x - b.x);
}

function linesFormParagraph(upper: PdfTextHit, lower: PdfTextHit, leftRef: number): boolean {
  const lineH = Math.max(upper.boxH, lower.boxH);
  const upperMid = upper.y + upper.boxH / 2;
  const lowerMid = lower.y + lower.boxH / 2;
  // Same row (e.g. adjacent table cells) — never a paragraph.
  if (Math.abs(lowerMid - upperMid) < lineH * 0.55) return false;
  // Must be below the previous line.
  if (lowerMid <= upperMid) return false;

  const gap = lower.y - (upper.y + upper.boxH);
  const maxGap = Math.max(0.018, lineH * 1.75);
  if (gap > maxGap) return false;

  const leftTol = Math.max(0.025, Math.max(upper.boxW, lower.boxW) * 0.12);
  if (lower.x < leftRef - leftTol) return false;
  if (Math.abs(lower.fontSize - upper.fontSize) > Math.max(2.5, upper.fontSize * 0.4)) {
    return false;
  }
  // Prose lines are similar width; skip stacking short table-like cells in a column.
  const wider = Math.max(upper.boxW, lower.boxW);
  const narrower = Math.min(upper.boxW, lower.boxW);
  if (wider > 0.04 && narrower / wider < 0.45) return false;

  return true;
}

/**
 * Grow a hit to the surrounding paragraph: consecutive lines with similar
 * left edge, font size, and line spacing. Table cells stay single-cell.
 */
export function expandHitToParagraph(hits: PdfTextHit[], seed: PdfTextHit): PdfTextHit {
  const seedLine = expandHitToLineRun(hits, seed);
  // Other cells on this row → treat as a table cell, not a paragraph.
  if (hasSameRowNeighbors(hits, seedLine)) return seedLine;

  const lines = collectLineBlocks(hits);
  if (lines.length === 0) return seedLine;

  let idx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const dist =
      Math.abs(l.y - seedLine.y) + Math.abs(l.x - seedLine.x) * 0.25;
    if (dist < bestDist) {
      bestDist = dist;
      idx = i;
    }
  }

  const leftRef = seedLine.x;
  let start = idx;
  let end = idx;
  while (start > 0 && linesFormParagraph(lines[start - 1], lines[start], leftRef)) {
    start -= 1;
  }
  while (end < lines.length - 1 && linesFormParagraph(lines[end], lines[end + 1], leftRef)) {
    end += 1;
  }

  const block = lines.slice(start, end + 1);
  if (block.length === 1) return seedLine;

  const left = Math.min(...block.map((l) => l.x));
  const right = Math.max(...block.map((l) => l.x + l.boxW));
  const top = Math.min(...block.map((l) => l.y));
  const bottom = Math.max(...block.map((l) => l.y + l.boxH));
  const text = block
    .map((l) => l.text.replace(/\s+/g, " ").trim())
    .filter((t) => t.length > 0)
    .join("\n");

  return {
    id: seed.id,
    text,
    x: left,
    y: top,
    boxW: Math.max(MIN_BOX_W, right - left),
    boxH: Math.max(MIN_BOX_H, bottom - top),
    fontSize: Math.max(...block.map((l) => l.fontSize)),
    fontName: seed.fontName,
  };
}

function guessOverlayFont(fontName: string): OverlayFontId {
  if (/courier|mono|typewriter/i.test(fontName)) return "courier";
  if (/times|georgia|garamond|serif|roman/i.test(fontName)) return "times";
  return "helvetica";
}

/** Build a covering overlay from a text hit (line or paragraph). */
export function overlayFromTextHit(
  page: number,
  hit: PdfTextHit,
  pageWidth = 612,
  pageHeight = 792,
): TextOverlay {
  const x = clamp01(hit.x - PAD_X);
  // Shift down slightly — PDF hit tops sit a hair above CSS Helvetica glyphs.
  const y = clamp01(hit.y + TEXT_Y_NUDGE_PTS / Math.max(1, pageHeight));
  const fontName = hit.fontName;
  const text = hit.text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
  const base: TextOverlay = {
    id: crypto.randomUUID(),
    page,
    x,
    y,
    boxW: Math.min(1 - x, Math.max(MIN_BOX_W, hit.boxW + PAD_X * 2)),
    boxH: Math.min(1 - y, Math.max(MIN_BOX_H, hit.boxH)),
    text,
    fontSize: Math.min(200, Math.max(2, Math.round(hit.fontSize) - 1)),
    fontFamily: guessOverlayFont(fontName),
    color: "#102033",
    backgroundColor: "#ffffff",
    bold: /bold|black|heavy/i.test(fontName),
    italic: /italic|oblique/i.test(fontName),
    underline: false,
    borderWidth: 0,
    borderColor: "#102033",
  };

  const fitted = fitOverlayBoxToText(base, pageWidth, pageHeight);
  const multi = text.includes("\n");
  return {
    ...base,
    boxW: Math.max(base.boxW, fitted.boxW),
    // Paragraphs: keep hit height so the white cover hides every original line.
    boxH: multi ? Math.max(base.boxH, fitted.boxH) : fitted.boxH,
  };
}
