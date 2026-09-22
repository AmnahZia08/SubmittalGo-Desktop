"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";

const ReactPdfDocument = dynamic(
  async () => {
    const mod = await import("react-pdf");
    return mod.Document;
  },
  { ssr: false },
);

const ReactPdfPage = dynamic(
  async () => {
    const mod = await import("react-pdf");
    return mod.Page;
  },
  { ssr: false },
);

let pdfWorkerConfigured = false;

/** Configure pdf.js worker once for browser PDF previews. */
export async function ensurePdfWorker() {
  if (pdfWorkerConfigured || typeof window === "undefined") return;
  const { pdfjs } = await import("react-pdf");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  pdfWorkerConfigured = true;
}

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
  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  const thumbHeight = Math.round(width * (180 / 130));
  const placeholderHeight = fit === "page" ? Math.round(width * 1.294) : thumbHeight;

  const page = (
    <ReactPdfPage
      pageNumber={pageNumber}
      width={width}
      renderAnnotationLayer={false}
      renderTextLayer={false}
      loading={
        <div
          className="animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
          style={{ width, height: placeholderHeight }}
        />
      }
    />
  );

  return (
    <div
      className={
        className ??
        "shrink-0 overflow-hidden rounded-[0.75rem] border border-[var(--sg-line)] bg-white"
      }
    >
      <ReactPdfDocument
        file={file}
        loading={
          <div
            className="animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
            style={{ width, height: placeholderHeight }}
          />
        }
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
      {showPageLabel ? (
        <div className="truncate px-1 py-1 text-center text-[10px] text-[var(--sg-muted)]">
          Page {pageNumber}
        </div>
      ) : null}
    </div>
  );
}
