"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { PDFDocument } from "pdf-lib";
import { ensurePdfWorker } from "./PdfThumb";
import { EditIcon } from "./ActionIcons";
import { getFile, putFile } from "../lib/fileStore";
import {
  generateSubmittalPdf,
  type AttachmentRow,
  type ProjectDetailRow,
} from "../lib/pdf/generateSubmittalPdf";
import { openPdfEditTab, CUSTOM_INDEX_FILE_ID, subscribePdfEditSaved } from "../lib/pdf/pdfEditNav";
import { isPdfFile } from "../lib/companyDocuments";

const DEBOUNCE_MS = 450;
/** A4 portrait ratio (height / width). */
const PAGE_ASPECT = 297 / 210;
const PREVIEW_EDIT_FILE_ID = "sm-live-preview-edit";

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

type PageEditTarget = {
  /** Opens the attachment PDF when set; otherwise edits the generated preview page. */
  attachment?: { fileId: string; name: string; page: number };
};

type SubmittalLivePreviewProps = {
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  /** Bump when attachment bytes change (e.g. after PDF edit). */
  revisionKey?: string;
  /** When true, load and use the custom index PDF from IndexedDB. */
  useCustomIndex?: boolean;
};

async function buildPageEditTargets(
  attachments: AttachmentRow[],
  useCustomIndex: boolean,
): Promise<PageEditTarget[]> {
  // Cover is always a generated page (edit via staged full preview).
  const targets: PageEditTarget[] = [{}];

  if (useCustomIndex) {
    const indexFile = await getFile(CUSTOM_INDEX_FILE_ID);
    if (indexFile && isPdfFile(indexFile)) {
      try {
        const bytes = new Uint8Array(await indexFile.arrayBuffer());
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const count = doc.getPageCount();
        for (let page = 1; page <= count; page++) {
          targets.push({
            attachment: {
              fileId: CUSTOM_INDEX_FILE_ID,
              name: indexFile.name || "Document index",
              page,
            },
          });
        }
      } catch {
        targets.push({});
      }
    } else {
      targets.push({});
    }
  } else {
    // Auto-generated Document Index page.
    targets.push({});
  }

  for (const attachment of attachments) {
    // Heading page for this attachment (generated).
    targets.push({});

    if (attachment.status === "na") {
      // Generated "Not applicable" placeholder page after the heading.
      targets.push({});
      continue;
    }

    if (attachment.status !== "attached") continue;
    const stored = await getFile(attachment.id);
    if (!stored || !isPdfFile(stored)) continue;

    try {
      const bytes = new Uint8Array(await stored.arrayBuffer());
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const count = doc.getPageCount();
      for (let page = 1; page <= count; page++) {
        targets.push({
          attachment: {
            fileId: attachment.id,
            name: attachment.name || attachment.storedFileName || "Attachment",
            page,
          },
        });
      }
    } catch {
      // Skip unreadable files; preview generation will surface errors separately.
    }
  }

  return targets;
}

/**
 * Debounced live preview of the generated submittal PDF, rendered page-by-page.
 * Page width tracks the column so pages stay fully visible without horizontal scroll.
 */
export function SubmittalLivePreview({
  projectDetails,
  attachments,
  revisionKey = "",
  useCustomIndex = false,
}: SubmittalLivePreviewProps) {
  const [file, setFile] = useState<File | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageTargets, setPageTargets] = useState<PageEditTarget[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [pageWidth, setPageWidth] = useState(320);
  const requestIdRef = useRef(0);
  const pagesHostRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<File | null>(null);
  fileRef.current = file;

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
    return subscribePdfEditSaved((msg) => {
      if (msg.fileId !== PREVIEW_EDIT_FILE_ID) return;
      void (async () => {
        const edited = await getFile(PREVIEW_EDIT_FILE_ID);
        if (!edited) return;
        // Clear pageCount until react-pdf loads the new file (avoids Invalid page request).
        setFile(edited);
        setPageCount(0);
        setStatus("ready");
      })();
    });
  }, []);

  useEffect(() => {
    const requestId = ++requestIdRef.current;
    setStatus("loading");

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const customIndexFile = useCustomIndex
            ? await getFile(CUSTOM_INDEX_FILE_ID)
            : null;
          const [bytes, targets] = await Promise.all([
            generateSubmittalPdf({
              projectDetails,
              attachments,
              customIndexFile,
            }),
            buildPageEditTargets(attachments, useCustomIndex),
          ]);
          if (requestId !== requestIdRef.current) return;

          const buf = bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer;
          const nextFile = new File([buf], "submittal-preview.pdf", {
            type: "application/pdf",
            lastModified: Date.now(),
          });

          if (requestId !== requestIdRef.current) return;

          // Reset pageCount before swapping the file so Page components never
          // request pages against a still-loading (or previous) Document.
          setFile(nextFile);
          setPageCount(0);
          setPageTargets(targets);
          setStatus("ready");
        } catch {
          if (requestId !== requestIdRef.current) return;
          setFile(null);
          setPageCount(0);
          setPageTargets([]);
          setStatus("error");
        }
      })();
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [projectDetails, attachments, revisionKey, useCustomIndex]);

  async function editPreviewPage(pageNumber: number) {
    const target = pageTargets[pageNumber - 1];
    if (target?.attachment) {
      openPdfEditTab({
        fileId: target.attachment.fileId,
        returnTo: "/submittal-go",
        name: target.attachment.name,
        page: target.attachment.page,
      });
      return;
    }

    const current = fileRef.current;
    if (!current) return;
    await putFile(PREVIEW_EDIT_FILE_ID, current);
    openPdfEditTab({
      fileId: PREVIEW_EDIT_FILE_ID,
      returnTo: "/submittal-go",
      name: "Submittal preview",
      page: pageNumber,
    });
  }

  const pageHeight = Math.round(pageWidth * PAGE_ASPECT);

  return (
    <div className="relative h-full min-h-0 min-w-0">
      <aside className="sg-panel absolute inset-0 flex flex-col overflow-hidden">
        <div className="sg-section-title shrink-0">Live preview</div>
        <p className="mt-1 shrink-0 text-xs text-[var(--sg-muted)]">
          Updates as you edit project details and attachments.
        </p>

        <div
          ref={pagesHostRef}
          className="mt-4 min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto"
        >
        {status === "loading" && !file ? (
          <div className="sg-empty text-xs">Preparing preview…</div>
        ) : null}

        {status === "error" ? (
          <div className="sg-alert sg-alert-error text-xs">
            Preview unavailable. Check attachments and try again.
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
              return (
                <div key={`${file.lastModified}-${pageNumber}`} className="mb-3 w-full last:mb-0">
                  <div className="group relative w-full overflow-hidden rounded-[0.9rem] border border-[var(--sg-line)] bg-white shadow-sm">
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
                    <button
                      type="button"
                      className="sg-icon-action absolute right-4 top-4 z-10 rounded-full shadow-sm opacity-100"
                      aria-label={`Edit page ${pageNumber}`}
                      title="Edit"
                      onClick={() => void editPreviewPage(pageNumber)}
                    >
                      <EditIcon />
                    </button>
                    <div className="truncate px-1 py-1 text-center text-[10px] text-[var(--sg-muted)]">
                      Page {pageNumber}
                    </div>
                  </div>
                </div>
              );
            })}
          </ReactPdfDocument>
        ) : null}

        {status === "ready" && !file ? (
          <div className="sg-empty text-xs">No pages to preview yet.</div>
        ) : null}

        {status === "loading" && file ? (
          <div className="text-center text-[11px] text-[var(--sg-muted)]">Updating…</div>
        ) : null}
      </div>
      </aside>
    </div>
  );
}
