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
import { isPdfFile } from "../lib/companyDocuments";
import { getFile, getFileRetry, putFile } from "../lib/fileStore";
import {
  generateSubmittalPdf,
  type AttachmentRow,
  type ProjectDetailRow,
} from "../lib/pdf/generateSubmittalPdf";
import { asPdfFile, getPdfPageCount } from "../lib/pdf/pdfFiles";
import {
  openPdfEditTab,
  clearStagedPreviewEdit,
  CUSTOM_INDEX_FILE_ID,
  hasStagedPreviewEditFlag,
  markStagedPreviewEdit,
  PREVIEW_EDIT_FILE_ID,
  subscribePdfEditSaved,
} from "../lib/pdf/pdfEditNav";
import {
  applyStoredOverlayLayerToPdf,
  hydratePreviewPersistenceFromDisk,
  stashPreviewPageTargets,
} from "../lib/pdf/previewOverlayLayer";

const DEBOUNCE_MS = 600;

type PageEditTarget = {
  /** Opens the attachment PDF when set; otherwise edits the generated preview page. */
  attachment?: { fileId: string; name: string; page: number };
  /** Attachment row this generated or file page belongs to. */
  sectionId?: string;
  /** Generated title page for an attachment (not a file page). */
  heading?: boolean;
};

export type SubmittalLivePreviewHandle = {
  scrollToSection: (sectionId: string) => void;
  /** Current preview PDF when ready (includes burned-in page edits). */
  getCurrentFile: () => File | null;
  /** True when the preview is showing a staged full-PDF edit (not a fresh regenerate). */
  hasStagedEdits: () => boolean;
};

type SubmittalLivePreviewProps = {
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  /** Bump when attachment bytes change (e.g. after PDF edit). */
  revisionKey?: string;
  /**
   * Bump when the staged full-preview PDF was edited (generated pages).
   * Loads `PREVIEW_EDIT_FILE_ID` from IndexedDB instead of regenerating.
   */
  previewEditTick?: number;
  /** When true, load and use the custom index PDF from IndexedDB. */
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
  });
}

async function buildPageEditTargets(
  attachments: AttachmentRow[],
  useCustomIndex: boolean,
): Promise<PageEditTarget[]> {
  const targets: PageEditTarget[] = [{}];

  if (useCustomIndex) {
    const indexFile = await getFile(CUSTOM_INDEX_FILE_ID);
    if (indexFile && isPdfFile(indexFile)) {
      try {
        const count = await getPdfPageCount(indexFile);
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
    targets.push({});
  }

  for (const attachment of attachments) {
    if (!attachment.hideHeading) {
      targets.push({ sectionId: attachment.id, heading: true });
    }

    if (attachment.status === "na") {
      targets.push({ sectionId: attachment.id });
      continue;
    }

    if (attachment.status !== "attached") continue;
    const stored = await getFile(attachment.id);
    if (!stored || !isPdfFile(stored)) continue;

    try {
      const count = await getPdfPageCount(stored);
      for (let page = 1; page <= count; page++) {
        targets.push({
          attachment: {
            fileId: attachment.id,
            name: attachment.name || attachment.storedFileName || "Attachment",
            page,
          },
          sectionId: attachment.id,
        });
      }
    } catch {
      // Skip unreadable files; preview generation will surface errors separately.
    }
  }

  return targets;
}

async function buildFreshPreviewPdf(
  projectDetails: ProjectDetailRow[],
  attachments: AttachmentRow[],
  useCustomIndex: boolean,
): Promise<{ file: File; targets: PageEditTarget[]; hasLayerEdits: boolean }> {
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
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  let nextFile = new File([buf], "submittal-preview.pdf", {
    type: "application/pdf",
    lastModified: Date.now(),
  });

  const applied = await applyStoredOverlayLayerToPdf(nextFile, targets);
  nextFile = applied.file;
  if (applied.hasLayerEdits) {
    await putFile(PREVIEW_EDIT_FILE_ID, asPdfFile(nextFile));
    await markStagedPreviewEdit();
  }

  return { file: nextFile, targets, hasLayerEdits: applied.hasLayerEdits };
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
  /** True while the on-screen preview is the staged full-PDF edit (not regenerated). */
  const stagedEditsRef = useRef(false);
  const previewDebounceTimerRef = useRef<number | undefined>(undefined);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const pageWidth = usePreviewPageWidth(widthProbeRef, {
    lockRef: lockPageWidthRef,
    quantize: 8,
  });

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  async function applyEditedPreview(inputKey?: string) {
    const edited = await getFileRetry(PREVIEW_EDIT_FILE_ID);
    if (!edited) return false;
    stagedEditsRef.current = true;
    await markStagedPreviewEdit();
    lastInputKeyRef.current =
      inputKey ??
      previewInputKey(projectDetails, attachments, revisionKey, useCustomIndex);
    setFile(asPdfFile(edited));
    setPageCount(0);
    setStatus("ready");
    try {
      setPageTargets(await buildPageEditTargets(attachments, useCustomIndex));
    } catch {
      // Keep the edited PDF even if targets fail to rebuild.
    }
    return true;
  }

  useEffect(() => {
    return subscribePdfEditSaved((msg) => {
      if (msg.fileId !== PREVIEW_EDIT_FILE_ID) return;
      // Cancel in-flight regenerate, then show staged PDF.
      requestIdRef.current += 1;
      void applyEditedPreview();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachments, useCustomIndex]);

  useEffect(() => {
    const inputKey = previewInputKey(projectDetails, attachments, revisionKey, useCustomIndex);
    if (inputKey === lastInputKeyRef.current && fileRef.current) return;

    const requestId = ++requestIdRef.current;
    if (previewDebounceTimerRef.current != null) {
      window.clearTimeout(previewDebounceTimerRef.current);
      previewDebounceTimerRef.current = undefined;
    }

    void (async () => {
      // Disk → localStorage before reading staged flag / overlay layer (Windows).
      await hydratePreviewPersistenceFromDisk();
      if (requestId !== requestIdRef.current) return;

      // True when form data actually changed after we already had a preview.
      const inputsChanged =
        lastInputKeyRef.current !== "" && lastInputKeyRef.current !== inputKey;
      // Prefer burned staged PDF when inputs did not change: after ?edited=
      // return, or when the durable staged flag is set (survives quit/relaunch).
      const preferStaged =
        !inputsChanged &&
        (previewEditTick > 0 || hasStagedPreviewEditFlag());

      if (preferStaged) {
        setStatus("loading");
        setErrorDetail(null);
        const ok = await applyEditedPreview(inputKey);
        if (requestId !== requestIdRef.current) return;
        if (ok) return;

        // Staged PDF missing — try overlay re-apply on a fresh generate.
        // If that also has nothing, do NOT show a clean regenerate (hides edits).
        try {
          const { file, targets, hasLayerEdits } = await buildFreshPreviewPdf(
            projectDetails,
            attachments,
            useCustomIndex,
          );
          if (requestId !== requestIdRef.current) return;
          if (hasLayerEdits) {
            lastInputKeyRef.current = inputKey;
            stagedEditsRef.current = true;
            setFile(file);
            setPageCount(0);
            setPageTargets(targets);
            setStatus("ready");
            return;
          }
          setFile(null);
          setPageCount(0);
          setPageTargets([]);
          setErrorDetail(
            "Saved edits could not be loaded. Try Edit → Save again, or restart the app.",
          );
          setStatus("error");
        } catch {
          if (requestId !== requestIdRef.current) return;
          setFile(null);
          setPageCount(0);
          setPageTargets([]);
          setErrorDetail(
            "Saved edits could not be loaded. Try Edit → Save again, or restart the app.",
          );
          setStatus("error");
        }
        return;
      }

      // Inputs changed (or first load) — regenerate from form data, then re-apply
      // any saved generated-page overlays (stamps / text / signatures).
      previewDebounceTimerRef.current = window.setTimeout(() => {
        setStatus("loading");
        setErrorDetail(null);
        void (async () => {
          try {
            const { file, targets, hasLayerEdits } = await buildFreshPreviewPdf(
              projectDetails,
              attachments,
              useCustomIndex,
            );
            if (requestId !== requestIdRef.current) return;

            lastInputKeyRef.current = inputKey;
            stagedEditsRef.current = hasLayerEdits;
            if (!hasLayerEdits) await clearStagedPreviewEdit();
            setFile(file);
            setPageCount(0);
            setPageTargets(targets);
            setStatus("ready");
          } catch {
            if (requestId !== requestIdRef.current) return;
            setFile(null);
            setPageCount(0);
            setPageTargets([]);
            setErrorDetail(null);
            setStatus("error");
          }
        })();
      }, DEBOUNCE_MS);
    })();

    return () => {
      if (previewDebounceTimerRef.current != null) {
        window.clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = undefined;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectDetails, attachments, revisionKey, useCustomIndex, previewEditTick]);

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
      hasStagedEdits: () => stagedEditsRef.current,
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

    const current = fileRef.current;
    if (!current) return;
    await putFile(PREVIEW_EDIT_FILE_ID, asPdfFile(current));
    // So pdf-edit can map overlays onto stable page roles on save.
    await stashPreviewPageTargets(pageTargets);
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
