"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { PDFDocument } from "pdf-lib";
import { ensurePdfWorker } from "./PdfThumb";
import { EditIcon } from "./ActionIcons";
import { PdfPageAppender } from "../lib/pdf/appendPdfPages";

const DEBOUNCE_MS = 400;
const PAGE_ASPECT = 297 / 210;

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

export type CustomPreviewNode = {
  id: string;
  file: File;
  pageNumber: number;
  sourceName: string;
};

type CustomSubmittalLivePreviewProps = {
  nodes: CustomPreviewNode[];
  /** Bump when node file bytes change. */
  revisionKey?: string;
  onEditNode: (node: CustomPreviewNode) => void;
};

async function buildCombinedPdf(nodes: CustomPreviewNode[]): Promise<File> {
  const appender = new PdfPageAppender();
  try {
    const out = await PDFDocument.create();
    const bytesByFile = new WeakMap<File, Uint8Array>();

    for (const n of nodes) {
      let bytes = bytesByFile.get(n.file);
      if (!bytes) {
        bytes = new Uint8Array(await n.file.arrayBuffer());
        bytesByFile.set(n.file, bytes);
      }
      await appender.appendPages(out, bytes, [n.pageNumber]);
    }

    const bytes = await out.save();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return new File([buf], "custom-submittal-preview.pdf", {
      type: "application/pdf",
      lastModified: Date.now(),
    });
  } finally {
    await appender.destroy();
  }
}

/**
 * Debounced live preview of the custom submittal page sequence.
 */
export function CustomSubmittalLivePreview({
  nodes,
  revisionKey = "",
  onEditNode,
}: CustomSubmittalLivePreviewProps) {
  const [file, setFile] = useState<File | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [pageWidth, setPageWidth] = useState(320);
  const requestIdRef = useRef(0);
  const pagesHostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  useEffect(() => {
    const el = pagesHostRef.current;
    if (!el) return;

    const update = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) setPageWidth(next);
    };
    update();

    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (nodes.length === 0) {
      setFile(null);
      setPageCount(0);
      setStatus("idle");
      return;
    }

    const requestId = ++requestIdRef.current;
    setStatus("loading");

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const nextFile = await buildCombinedPdf(nodes);
          if (requestId !== requestIdRef.current) return;
          // Reset pageCount before swapping the file so Page components never
          // request pages against a still-loading (or previous) Document.
          setFile(nextFile);
          setPageCount(0);
          setStatus("ready");
        } catch {
          if (requestId !== requestIdRef.current) return;
          setFile(null);
          setPageCount(0);
          setStatus("error");
        }
      })();
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [nodes, revisionKey]);

  const pageHeight = Math.round(pageWidth * PAGE_ASPECT);

  return (
    <div className="relative h-full min-h-0 min-w-0">
      <aside className="sg-panel absolute inset-0 flex flex-col overflow-hidden">
        <div className="sg-section-title shrink-0">Live preview</div>
        <p className="mt-1 shrink-0 text-xs text-[var(--sg-muted)]">
          Updates as you insert, remove, or edit pages.
        </p>

        <div
          ref={pagesHostRef}
          className="mt-4 min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto"
        >
        {nodes.length === 0 ? (
          <div className="sg-empty text-xs">Upload a template to preview pages.</div>
        ) : null}

        {status === "loading" && !file && nodes.length > 0 ? (
          <div className="sg-empty text-xs">Preparing preview…</div>
        ) : null}

        {status === "error" ? (
          <div className="sg-alert sg-alert-error text-xs">
            Preview unavailable. Check your documents and try again.
          </div>
        ) : null}

        {file ? (
          <ReactPdfDocument
            key={file.lastModified}
            file={file}
            onLoadSuccess={({ numPages }) => setPageCount(numPages)}
            loading={
              <div
                className="w-full animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
                style={{ height: pageHeight }}
              />
            }
            error={
              <div className="sg-alert sg-alert-error text-xs">Preview unavailable</div>
            }
          >
            {Array.from({ length: pageCount }, (_, i) => {
              const pageNumber = i + 1;
              const node = nodes[i];
              return (
                <div key={`${file.lastModified}-${pageNumber}`} className="mb-3 w-full last:mb-0">
                  <div className="relative w-full overflow-hidden rounded-[0.9rem] border border-[var(--sg-line)] bg-white shadow-sm">
                    <div
                      className="flex w-full items-center justify-center"
                      style={{ minHeight: pageHeight }}
                    >
                      <ReactPdfPage
                        pageNumber={pageNumber}
                        width={pageWidth}
                        renderAnnotationLayer={false}
                        renderTextLayer={false}
                        loading={
                          <div
                            className="w-full animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
                            style={{ height: pageHeight }}
                          />
                        }
                      />
                    </div>
                    {node ? (
                      <button
                        type="button"
                        className="sg-icon-action absolute right-4 top-4 z-10 rounded-full shadow-sm"
                        aria-label={`Edit page ${pageNumber}`}
                        title="Edit"
                        onClick={() => onEditNode(node)}
                      >
                        <EditIcon />
                      </button>
                    ) : null}
                    <div className="truncate px-1 py-1 text-center text-[10px] text-[var(--sg-muted)]">
                      Page {pageNumber}
                      {node?.sourceName ? ` · ${node.sourceName}` : ""}
                    </div>
                  </div>
                </div>
              );
            })}
          </ReactPdfDocument>
        ) : null}

        {status === "loading" && file ? (
          <div className="text-center text-[11px] text-[var(--sg-muted)]">Updating…</div>
        ) : null}
      </div>
      </aside>
    </div>
  );
}
