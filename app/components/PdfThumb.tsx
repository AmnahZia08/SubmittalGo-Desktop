"use client";

import { useEffect, useState } from "react";
import { getPdfBytes } from "../lib/pdf/pdfBytes";
import { ReactPdfDocument, ReactPdfPage, ensurePdfWorker } from "./ReactPdf";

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

/**
 * Client-side first-page (or any page) PDF thumbnail via react-pdf / pdf.js.
 * Accepts a browser `File`/`Blob` — works for IndexedDB-stored attachments.
 */
export function PdfThumb({
  file,
  pageNumber = 1,
  width = 72,
  className,
  showPageLabel = false,
  fit = "thumb",
}: PdfThumbProps) {
  const [source, setSource] = useState<{ data: Uint8Array } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setFailed(false);
    void getPdfBytes(file)
      .then((bytes) => {
        if (cancelled) return;
        // Fresh copy: pdf.js may transfer/detach the buffer it receives.
        setSource({ data: bytes.slice() });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  const thumbHeight = Math.round(width * (180 / 130));
  const placeholderHeight = fit === "page" ? Math.round(width * 1.294) : thumbHeight;
  const placeholder = (
    <div
      className="animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
      style={{ width, height: placeholderHeight }}
    />
  );

  const page = (
    <ReactPdfPage
      pageNumber={pageNumber}
      width={width}
      renderAnnotationLayer={false}
      renderTextLayer={false}
      loading={placeholder}
    />
  );

  return (
    <div
      className={
        className ??
        "shrink-0 overflow-hidden rounded-[0.75rem] border border-[var(--sg-line)] bg-white"
      }
    >
      {failed ? (
        <div
          className="flex items-center justify-center rounded-lg bg-[var(--sg-warn-soft)] p-2 text-center text-[10px] text-[var(--sg-warn)]"
          style={{ width, height: placeholderHeight }}
        >
          Preview unavailable
        </div>
      ) : !source ? (
        placeholder
      ) : (
        <ReactPdfDocument
          file={source}
          loading={placeholder}
          error={
            <div
              className="flex items-center justify-center rounded-lg bg-[var(--sg-warn-soft)] p-2 text-center text-[10px] text-[var(--sg-warn)]"
              style={{ width, height: placeholderHeight }}
            >
              Preview unavailable
            </div>
          }
        >
          {fit === "page" ? (
            page
          ) : (
            <div
              className="flex items-center justify-center"
              style={{ width, minHeight: thumbHeight }}
            >
              {page}
            </div>
          )}
        </ReactPdfDocument>
      )}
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
