"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getPdfBytes } from "../lib/pdf/pdfBytes";
import {
  acquirePdfDocumentParam,
  canUseBlobUrls,
  pdfDocumentParam,
  retryPdfDocumentParam,
} from "./pdfDocumentSource";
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

type PdfSource = {
  /** Browser File this source was built from (identity for reorder / skip-reload). */
  file: File;
  /** Bytes of the shown PDF (read-only; used to detect identical replacements). */
  master: Uint8Array;
  /** The Blob pdf.js loads from (stays the first File when bytes are unchanged). */
  urlFile: Blob;
  /**
   * Stable value for `<Document file={docFile} />`: a `{ url }` (blob: URL) that
   * pdf.js can reload any number of times. A `{ data }` buffer would be detached
   * by the pdf.js worker after the first load and fail on any reload.
   */
  docFile: { url: string } | { data: Uint8Array };
};

function docFileFor(urlFile: Blob, master: Uint8Array): PdfSource["docFile"] {
  // Fallback (no blob URLs, e.g. some test environments): disposable copy.
  return canUseBlobUrls() ? pdfDocumentParam(urlFile) : { data: master.slice() };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Client-side first-page (or any page) PDF thumbnail via react-pdf / pdf.js.
 * Accepts a browser `File`/`Blob` — works for IndexedDB-stored attachments.
 *
 * Keeps the previous frame while a replacement File loads so reorder does not
 * flash empty thumbs. Uses a stable Document `file` prop so parent re-renders
 * (drag-reorder) do not re-parse into a detached ArrayBuffer.
 */
export function PdfThumb({
  file,
  pageNumber = 1,
  width = 72,
  className,
  showPageLabel = false,
  fit = "thumb",
}: PdfThumbProps) {
  const [source, setSource] = useState<PdfSource | null>(null);
  const [failed, setFailed] = useState(false);
  const sourceRef = useRef<PdfSource | null>(null);
  const recoverAttemptsRef = useRef(0);
  sourceRef.current = source;

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Same File instance (e.g. drag-reorder) — keep current bitmap, do not blank.
    if (sourceRef.current?.file === file) {
      setFailed(false);
      return;
    }

    setFailed(false);
    recoverAttemptsRef.current = 0;
    void getPdfBytes(file)
      .then((bytes) => {
        if (cancelled) return;
        // A different File with identical bytes (e.g. re-read from storage after
        // a save): keep the rendered page instead of re-parsing the same PDF.
        const current = sourceRef.current;
        if (current && sameBytes(current.master, bytes)) {
          setSource({ ...current, file });
          return;
        }
        setSource({
          file,
          master: bytes,
          urlFile: file,
          docFile: docFileFor(file, bytes),
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  // Keep the blob: URL alive while this thumbnail shows it.
  const urlFile = source?.urlFile ?? null;
  useEffect(() => {
    if (!urlFile || !canUseBlobUrls()) return;
    return acquirePdfDocumentParam(urlFile);
  }, [urlFile]);

  const recoverDetachedBuffer = useCallback(() => {
    const current = sourceRef.current;
    if (!current || recoverAttemptsRef.current >= 2) {
      setFailed(true);
      return;
    }
    recoverAttemptsRef.current += 1;
    // Retry the load with a fresh param object (same bytes).
    setSource({
      ...current,
      docFile: canUseBlobUrls()
        ? retryPdfDocumentParam(current.urlFile)
        : { data: current.master.slice() },
    });
    setFailed(false);
  }, []);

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

  const showError = failed && (source == null || source.file === file);

  return (
    <div
      className={
        className ??
        "shrink-0 overflow-hidden rounded-[0.75rem] border border-[var(--sg-line)] bg-white"
      }
    >
      {showError && source == null ? (
        <div
          className="flex items-center justify-center rounded-lg bg-[var(--sg-warn-soft)] p-2 text-center text-[10px] text-[var(--sg-warn)]"
          style={{ width, height: placeholderHeight }}
        >
          Preview unavailable
        </div>
      ) : source == null ? (
        placeholder
      ) : (
        <ReactPdfDocument
          // Stable reference — do not wrap as `{ data: source.data }` inline.
          file={source.docFile}
          loading={source.file === file ? placeholder : null}
          onLoadError={recoverDetachedBuffer}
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
