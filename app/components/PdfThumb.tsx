"use client";

import { useEffect, useRef, useState } from "react";
import { getPdfBytes } from "../lib/pdf/pdfBytes";
import { getPdfPageImage, retainPdfDocument } from "../lib/pdf/pdfPageImages";

export { ensurePdfWorker } from "./ReactPdf";

type PdfThumbProps = {
  file: File;
  pageNumber?: number;
  width?: number;
  className?: string;
  showPageLabel?: boolean;
  /**
   * `thumb` (default): fixed aspect shell for grids/cards.
   * `page`: size exactly to the rendered page — required for overlay hit-testing.
   */
  fit?: "thumb" | "page";
};

type Shown = {
  /** File prop this image was requested for. */
  file: File;
  /** Blob actually rendered (stays the first File when bytes are unchanged). */
  renderFile: Blob;
  pageNumber: number;
  width: number;
  url: string;
  /** Page width / height. */
  aspect: number;
};

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * First-page (or any page) PDF thumbnail.
 *
 * Renders through app/lib/pdf/pdfPageImages.ts: one shared pdf.js document per
 * file and a cached image per page/size, shown as a plain <img>. No canvas stays
 * alive per thumbnail, so long Custom documents no longer exhaust graphics
 * memory (black thumbnails / window flicker on Windows).
 *
 * Keeps the previous image while a replacement loads so reorder and resizing
 * never flash empty, and skips re-rendering when a new File has identical bytes.
 */
export function PdfThumb({
  file,
  pageNumber = 1,
  width = 72,
  className,
  showPageLabel = false,
  fit = "thumb",
}: PdfThumbProps) {
  const [shown, setShown] = useState<Shown | null>(null);
  /** The file/page whose render failed (so a new request clears it implicitly). */
  const [failedFor, setFailedFor] = useState<{ file: File; pageNumber: number } | null>(null);
  const shownRef = useRef<Shown | null>(null);
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      // Same bytes as what is shown (e.g. re-read after a save): reuse its render.
      let renderFile: Blob = file;
      const current = shownRef.current;
      if (current && current.file !== file) {
        try {
          const [a, b] = await Promise.all([
            getPdfBytes(current.renderFile),
            getPdfBytes(file),
          ]);
          if (sameBytes(a, b)) renderFile = current.renderFile;
        } catch {
          // fall through and render the new file
        }
      }
      if (cancelled) return;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const image = await getPdfPageImage(renderFile, pageNumber, width);
          if (cancelled) return;
          setShown({ file, renderFile, pageNumber, width, url: image.url, aspect: image.aspect });
          return;
        } catch (err) {
          if (cancelled) return;
          if (attempt === 1) {
            console.error("[PdfThumb] render failed", err);
            setFailedFor({ file, pageNumber });
            return;
          }
          await new Promise((r) => setTimeout(r, 300));
          if (cancelled) return;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file, pageNumber, width]);

  // Keep the shared document/images alive while this thumbnail shows them.
  const renderFile = shown?.renderFile ?? null;
  useEffect(() => {
    if (!renderFile) return;
    return retainPdfDocument(renderFile);
  }, [renderFile]);

  const thumbHeight = Math.round(width * (180 / 130));
  const pageHeight = shown ? Math.round(width / Math.max(0.1, shown.aspect)) : Math.round(width * 1.294);
  const placeholderHeight = fit === "page" ? pageHeight : thumbHeight;
  const placeholder = (
    <div
      className="animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
      style={{ width, height: placeholderHeight }}
    />
  );

  const showError =
    failedFor != null && failedFor.file === file && failedFor.pageNumber === pageNumber;

  let body: React.ReactNode;
  if (showError) {
    body = (
      <div
        className="flex items-center justify-center rounded-lg bg-[var(--sg-warn-soft)] p-2 text-center text-[10px] text-[var(--sg-warn)]"
        style={{ width, height: placeholderHeight }}
      >
        Preview unavailable
      </div>
    );
  } else if (!shown) {
    body = placeholder;
  } else if (fit === "page") {
    body = (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={shown.url}
        alt=""
        draggable={false}
        className="block select-none"
        style={{ width, height: pageHeight }}
      />
    );
  } else {
    body = (
      <div className="flex items-center justify-center" style={{ width, minHeight: thumbHeight }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={shown.url}
          alt=""
          draggable={false}
          className="block max-w-full select-none"
          style={{ width, height: Math.round(width / Math.max(0.1, shown.aspect)) }}
        />
      </div>
    );
  }

  return (
    <div
      className={
        className ??
        "shrink-0 overflow-hidden rounded-[0.75rem] border border-[var(--sg-line)] bg-white"
      }
    >
      {body}
      {showPageLabel ? (
        <div className="truncate px-1 py-1 text-center text-[10px] text-[var(--sg-muted)]">
          Page {pageNumber}
        </div>
      ) : null}
    </div>
  );
}

export function pdfThumbPlaceholderHeight(width: number, fit: "thumb" | "page" = "thumb") {
  return fit === "page" ? Math.round(width * 1.294) : Math.round(width * (180 / 130));
}
