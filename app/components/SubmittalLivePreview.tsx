"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { PagePreviewModal } from "./PagePreviewModal";
import { PreviewErrorBoundary } from "./PreviewErrorBoundary";
import { PreviewPageActions } from "./PreviewPageActions";
import { PAGE_ASPECT, PreviewFrame, usePreviewPageWidth } from "./PreviewFrame";
import { ReactPdfDocument, ReactPdfPage, ensurePdfWorker } from "./ReactPdf";
import { VisibleOnScroll } from "./VisibleOnScroll";
import { putFile } from "../lib/fileStore";
import type { AttachmentRow, ProjectDetailRow } from "../lib/pdf/generateSubmittalPdf";
import { asPdfFile } from "../lib/pdf/pdfFiles";
import { openPdfEditTab, PREVIEW_EDIT_FILE_ID } from "../lib/pdf/pdfEditNav";
import {
  stashPreviewPageTargets,
  type PreviewPageTargetSnapshot,
} from "../lib/pdf/previewOverlayLayer";
import { buildSubmittalWithEdits } from "../lib/pdf/submittalWithEdits";

const DEBOUNCE_MS = 600;

type PageEditTarget = PreviewPageTargetSnapshot;

export type SubmittalLivePreviewHandle = {
  scrollToSection: (sectionId: string) => void;
  /** Current preview PDF when ready (includes the overlay layer). */
  getCurrentFile: () => File | null;
};

type SubmittalLivePreviewProps = {
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  /** Bump when attachment bytes change (e.g. after PDF edit). */
  revisionKey?: string;
  /** Bump after preview-page edits were saved so the preview rebuilds. */
  previewEditTick?: number;
  /** False until the parent has restored form state; avoids a throwaway build. */
  formReady?: boolean;
  /** When true, load and use the custom index PDF from disk. */
  useCustomIndex?: boolean;
  /**
   * Freeze page-width measurement (e.g. while the add-attachment form is open).
   * Prevents ResizeObserver feedback when the left column reflows at some breakpoints.
   */
  lockPageWidth?: boolean;
  /** Remove one source page, or hide a generated heading page. */
  onRemovePage?: (info: {
    fileId?: string;
    page?: number;
    sectionId?: string;
    heading?: boolean;
  }) => void;
};

function previewInputKey(
  projectDetails: ProjectDetailRow[],
  attachments: AttachmentRow[],
  revisionKey: string,
  useCustomIndex: boolean,
  previewEditTick: number,
) {
  return JSON.stringify({
    projectDetails,
    attachments: attachments.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      storedFileLastModified: row.storedFileLastModified,
      storedFileSize: row.storedFileSize,
      hideHeading: row.hideHeading,
      remarks: row.remarks,
    })),
    revisionKey,
    useCustomIndex,
    previewEditTick,
  });
}

/**
 * Debounced live preview of the generated submittal PDF, rendered page-by-page.
 * Only pages near the viewport mount a pdf.js canvas.
 */
export const SubmittalLivePreview = forwardRef<
  SubmittalLivePreviewHandle,
  SubmittalLivePreviewProps
>(function SubmittalLivePreview(
  {
    projectDetails,
    attachments,
    revisionKey = "",
    previewEditTick = 0,
    formReady = true,
    useCustomIndex = false,
    lockPageWidth = false,
    onRemovePage,
  },
  ref,
) {
  const [file, setFile] = useState<File | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageTargets, setPageTargets] = useState<PageEditTarget[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [previewPage, setPreviewPage] = useState<number | null>(null);
  const requestIdRef = useRef(0);
  const pagesHostRef = useRef<HTMLDivElement | null>(null);
  const pendingSectionRef = useRef<string | null>(null);
  const widthProbeRef = useRef<HTMLDivElement | null>(null);
  const lockPageWidthRef = useRef(lockPageWidth);
  lockPageWidthRef.current = lockPageWidth;
  const fileRef = useRef<File | null>(null);
  fileRef.current = file;
  const lastInputKeyRef = useRef<string>("");
  /** Generated PDF without overlay edits — handed to the editor. */
  const cleanFileRef = useRef<File | null>(null);
  const previewDebounceTimerRef = useRef<number | undefined>(undefined);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const pageWidth = usePreviewPageWidth(widthProbeRef, {
    lockRef: lockPageWidthRef,
    quantize: 8,
  });

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  useEffect(() => {
    if (!formReady) return;

    const inputKey = previewInputKey(
      projectDetails,
      attachments,
      revisionKey,
      useCustomIndex,
      previewEditTick,
    );
    if (inputKey === lastInputKeyRef.current && fileRef.current) return;

    const requestId = ++requestIdRef.current;
    if (previewDebounceTimerRef.current != null) {
      window.clearTimeout(previewDebounceTimerRef.current);
      previewDebounceTimerRef.current = undefined;
    }

    const run = () => {
      setStatus("loading");
      setErrorDetail(null);
      void (async () => {
        try {
          const built = await buildSubmittalWithEdits({
            projectDetails,
            attachments,
            useCustomIndex,
          });
          if (requestId !== requestIdRef.current) return;
          lastInputKeyRef.current = inputKey;
          cleanFileRef.current = built.clean;
          setFile(built.file);
          setPageCount(0);
          setPageTargets(built.targets);
          setStatus("ready");
        } catch (err) {
          if (requestId !== requestIdRef.current) return;
          console.error("[preview] build failed", err);
          setFile(null);
          cleanFileRef.current = null;
          setPageCount(0);
          setPageTargets([]);
          setErrorDetail(
            err instanceof Error && err.message
              ? `Preview unavailable: ${err.message}`
              : null,
          );
          setStatus("error");
        }
      })();
    };

    // First build (mount / return from the editor) runs at once; typing is debounced.
    if (!fileRef.current) {
      run();
    } else {
      previewDebounceTimerRef.current = window.setTimeout(run, DEBOUNCE_MS);
    }

    return () => {
      if (previewDebounceTimerRef.current != null) {
        window.clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = undefined;
      }
    };
  }, [projectDetails, attachments, revisionKey, useCustomIndex, previewEditTick, formReady]);

  const scrollToSection = useCallback((sectionId: string) => {
    pendingSectionRef.current = sectionId;
    const host = pagesHostRef.current;
    if (!host) return;
    const el = host.querySelector(`[data-preview-section="${CSS.escape(sectionId)}"]`);
    if (!(el instanceof HTMLElement)) return;
    const top = Math.max(
      0,
      el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop - 8,
    );
    host.scrollTop = top;
    requestAnimationFrame(() => {
      host.scrollTop = top;
    });
    pendingSectionRef.current = null;
  }, []);

  useEffect(() => {
    if (!pendingSectionRef.current) return;
    scrollToSection(pendingSectionRef.current);
  }, [pageCount, file, scrollToSection]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToSection,
      getCurrentFile: () => fileRef.current,
    }),
    [scrollToSection],
  );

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

    const clean = cleanFileRef.current;
    if (!clean) return;
    try {
      // The editor gets the overlay-free PDF and loads this preview's overlays
      // from the layer as editable items (so they can be moved or deleted).
      await putFile(PREVIEW_EDIT_FILE_ID, asPdfFile(clean));
      await stashPreviewPageTargets(pageTargets);
    } catch (err) {
      window.alert(
        err instanceof Error && err.message
          ? `Could not open the editor: ${err.message}`
          : "Could not open the editor. Please try again.",
      );
      return;
    }
    openPdfEditTab({
      fileId: PREVIEW_EDIT_FILE_ID,
      returnTo: "/submittal-go",
      name: "Submittal preview",
      page: pageNumber,
    });
  }

  const pageHeight = Math.round(pageWidth * PAGE_ASPECT);
  const pagePlaceholder = (
    <div
      className="w-full animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
      style={{ height: pageHeight }}
    />
  );

  return (
    <PreviewErrorBoundary>
      <PreviewFrame
        title="Live preview"
        subtitle="Updates as you edit project details and attachments."
        widthProbeRef={widthProbeRef}
        pagesHostRef={pagesHostRef}
      >
        {status === "loading" && !file ? (
          <div className="sg-empty text-xs">Preparing preview…</div>
        ) : null}

        {status === "error" ? (
          <div className="sg-alert sg-alert-error text-xs">
            {errorDetail ||
              "Preview unavailable. Check attachments and try again."}
          </div>
        ) : null}

        {file ? (
          <ReactPdfDocument
            key={file.lastModified}
            file={file}
            onLoadSuccess={({ numPages }) => setPageCount(numPages)}
            loading={pagePlaceholder}
            error={<div className="sg-alert sg-alert-error text-xs">Preview unavailable</div>}
          >
            {Array.from({ length: pageCount }, (_, i) => {
              const pageNumber = i + 1;
              const sectionId = pageTargets[i]?.sectionId;
              return (
                <div
                  key={`${file.lastModified}-${pageNumber}`}
                  data-preview-section={sectionId}
                  className="mb-3 w-full last:mb-0"
                >
                  <div className="group relative w-full overflow-hidden rounded-[0.9rem] border border-[var(--sg-line)] bg-white shadow-sm">
                    <VisibleOnScroll
                      rootRef={pagesHostRef}
                      placeholder={pagePlaceholder}
                      className="flex w-full items-center justify-center"
                    >
                      <div
                        className="flex w-full items-center justify-center"
                        style={{ minHeight: pageHeight }}
                      >
                        <ReactPdfPage
                          pageNumber={pageNumber}
                          width={pageWidth}
                          renderAnnotationLayer={false}
                          renderTextLayer={false}
                          loading={pagePlaceholder}
                        />
                      </div>
                    </VisibleOnScroll>
                    <PreviewPageActions
                      pageLabel={`page ${pageNumber}`}
                      onView={() => setPreviewPage(pageNumber)}
                      onEdit={() => void editPreviewPage(pageNumber)}
                      onRemove={
                        pageTargets[i]?.attachment || pageTargets[i]?.heading
                          ? () => {
                              const target = pageTargets[i];
                              onRemovePage?.({
                                fileId: target?.attachment?.fileId,
                                page: target?.attachment?.page,
                                sectionId: target?.sectionId,
                                heading: target?.heading,
                              });
                            }
                          : undefined
                      }
                    />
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
      </PreviewFrame>
      {file && previewPage != null ? (
        <PagePreviewModal
          file={file}
          pageNumber={previewPage}
          onClose={() => setPreviewPage(null)}
        />
      ) : null}
    </PreviewErrorBoundary>
  );
});
