"use client";

import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { PDFDocument } from "pdf-lib";
import { AppHeader } from "../components/AppHeader";
import { CompanyDocumentsPicker } from "../components/CompanyDocumentsPicker";
import { CustomPageStrip } from "../components/CustomPageStrip";
import {
  CustomSubmittalLivePreview,
  type CustomSubmittalLivePreviewHandle,
} from "../components/CustomSubmittalLivePreview";
import { AuthChecking, useRequireSession } from "../lib/auth/useRequireSession";
import { validateCompanyDocumentFiles } from "../lib/companyDocuments";
import {
  deleteFile,
  deleteFileKeys,
  getFile,
  getFileRetry,
  listFileKeys,
  putFile,
} from "../lib/fileStore";
import { PdfPageAppender } from "../lib/pdf/appendPdfPages";
import { compressPdfUnderMaxBytes } from "../lib/pdf/compressPdf";
import { asPdfFile, getPdfPageCount, mergeSelectedFiles } from "../lib/pdf/pdfFiles";
import { getPdfBytes } from "../lib/pdf/pdfBytes";
import { openPdfEditTab, subscribePdfEditSaved } from "../lib/pdf/pdfEditNav";
import { useBodyScrollLock } from "../lib/useBodyScrollLock";
import { readState, removeState, writeStateSoon } from "../lib/durableState";
import {
  CUSTOM_STORAGE_KEY,
  type PersistedCustomSubmittal,
} from "../lib/customSubmittalStore";

type PageNode = {
  id: string;
  /** IndexedDB key for the shared source PDF. */
  storeId: string;
  file: File;
  pageNumber: number; // 1-based
  sourceName: string;
};

function UploadModal({
  open,
  title,
  subtitle,
  confirmText,
  busyText,
  isBusy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  confirmText: string;
  busyText: string;
  isBusy: boolean;
  onClose: () => void;
  onConfirm: (files: File[]) => Promise<void>;
}) {
  const fileInputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [companyDocKeys, setCompanyDocKeys] = useState<string[]>([]);
  const [companyFiles, setCompanyFiles] = useState<File[]>([]);
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const selectedFiles = useMemo(
    () => [...companyFiles, ...uploadedFiles],
    [companyFiles, uploadedFiles],
  );
  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) {
      setCompanyDocKeys([]);
      setCompanyFiles([]);
      setUploadedFiles([]);
      setUploadError(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="sg-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${fileInputId}-title`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div className="sg-panel w-full max-w-lg">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div id={`${fileInputId}-title`} className="sg-title text-[1.35rem]">
              {title}
            </div>
            {subtitle ? <div className="sg-subtitle">{subtitle}</div> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="sg-btn sg-btn-secondary sg-btn-icon"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <CompanyDocumentsPicker
            selectedIds={companyDocKeys}
            disabled={isBusy}
            onSelectionChange={(ids, files) => {
              setCompanyDocKeys(ids);
              setCompanyFiles(files);
              setUploadError(null);
            }}
          />

          <div>
            <label className="sg-label" htmlFor={fileInputId}>
              Or upload files for this insert only
            </label>
            <label htmlFor={fileInputId} className="sg-btn sg-btn-secondary mt-1 cursor-pointer">
              Choose file
            </label>
            <input
              id={fileInputId}
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="sr-only"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                setUploadError(null);
                if (files.length === 0) return;
                try {
                  const { accepted, skippedMessage } = validateCompanyDocumentFiles(files);
                  setUploadedFiles((prev) => [...prev, ...accepted]);
                  setUploadError(skippedMessage);
                } catch (err) {
                  setUploadError(
                    err instanceof Error ? err.message : "Only PDF files are allowed.",
                  );
                }
              }}
            />
            <div className="mt-2 text-xs text-[var(--sg-muted)]">
              {selectedFiles.length > 0
                ? `${selectedFiles.length} file${selectedFiles.length === 1 ? "" : "s"} selected${
                    companyFiles.length > 0 && uploadedFiles.length > 0
                      ? ` (${companyFiles.length} company + ${uploadedFiles.length} uploaded)`
                      : selectedFiles[0]
                        ? `: ${selectedFiles[0].name}`
                        : ""
                  }`
                : "PDF only. No document selected."}
            </div>
            {uploadError ? (
              <p className="mt-1.5 text-xs text-[var(--sg-danger,#b42318)]">{uploadError}</p>
            ) : null}
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="sg-btn sg-btn-secondary h-10"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy || selectedFiles.length === 0}
            onClick={async () => {
              if (selectedFiles.length === 0) return;
              await onConfirm(selectedFiles);
            }}
            className="sg-btn sg-btn-primary h-10"
          >
            {isBusy ? busyText : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function CustomSubmittalPage() {
  return (
    <Suspense fallback={<AuthChecking />}>
      <CustomSubmittalInner />
    </Suspense>
  );
}

function CustomSubmittalInner() {
  const { session, checking } = useRequireSession();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [templateStoreId, setTemplateStoreId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<PageNode[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isLoadingTemplate, setIsLoadingTemplate] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [fileRevisions, setFileRevisions] = useState<Record<string, number>>({});

  const [insertModalOpen, setInsertModalOpen] = useState(false);
  const [insertAfterIndex, setInsertAfterIndex] = useState<number | null>(null);
  const [isInserting, setIsInserting] = useState(false);
  const previewRef = useRef<CustomSubmittalLivePreviewHandle>(null);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const templateStoreIdRef = useRef(templateStoreId);
  templateStoreIdRef.current = templateStoreId;
  const templateInputId = useId();

  const canInsert = useMemo(() => nodes.length > 0 && !isLoadingTemplate, [nodes.length, isLoadingTemplate]);
  const canDownload = useMemo(
    () => nodes.length > 0 && !isLoadingTemplate && !isInserting && !isDownloading,
    [isDownloading, isInserting, isLoadingTemplate, nodes.length],
  );

  const previewRevisionKey = useMemo(
    () =>
      [
        nodes.map((n) => `${n.id}:${n.storeId}:${n.pageNumber}`).join("|"),
        Object.entries(fileRevisions)
          .map(([id, rev]) => `${id}:${rev}`)
          .join("|"),
      ].join("::"),
    [nodes, fileRevisions],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const raw = readState(CUSTOM_STORAGE_KEY);
        if (!raw) {
          if (!cancelled) setHydrated(true);
          return;
        }
        const parsed = JSON.parse(raw) as PersistedCustomSubmittal;
        if (!parsed || !Array.isArray(parsed.nodes)) {
          if (!cancelled) setHydrated(true);
          return;
        }

        const fileCache = new Map<string, File>();
        async function loadStored(storeId: string): Promise<File | null> {
          const cached = fileCache.get(storeId);
          if (cached) return cached;
          const file = await getFile(storeId);
          if (file) {
            const normalized = asPdfFile(file);
            fileCache.set(storeId, normalized);
            return normalized;
          }
          return file;
        }

        const restoredNodes: PageNode[] = [];
        for (const n of parsed.nodes) {
          if (!n?.id || !n.storeId) continue;
          const file = await loadStored(n.storeId);
          if (!file) continue;
          restoredNodes.push({
            id: n.id,
            storeId: n.storeId,
            file,
            pageNumber: Math.max(1, Number(n.pageNumber) || 1),
            sourceName: typeof n.sourceName === "string" ? n.sourceName : file.name,
          });
        }

        if (cancelled) return;

        if (parsed.templateStoreId) {
          const tpl = await loadStored(parsed.templateStoreId);
          if (tpl) {
            setTemplateFile(tpl);
            setTemplateStoreId(parsed.templateStoreId);
          } else if (parsed.templateName) {
            setTemplateStoreId(parsed.templateStoreId);
          }
        }
        setNodes(restoredNodes);
        if (!cancelled) setHydrated(true);
      } catch (err) {
        // Do NOT mark hydrated: that would save an empty workspace over the
        // stored one. A file that is temporarily unreadable must not erase pages.
        console.error("[custom] restore failed", err);
        if (!cancelled) {
          setRestoreError(
            "Your saved custom submittal could not be loaded right now. Nothing was deleted — please restart Submittal Go.",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const payload: PersistedCustomSubmittal = {
      templateStoreId,
      templateName: templateFile?.name ?? null,
      nodes: nodes.map(({ id, storeId, pageNumber, sourceName }) => ({
        id,
        storeId,
        pageNumber,
        sourceName,
      })),
    };
    writeStateSoon(CUSTOM_STORAGE_KEY, JSON.stringify(payload));
  }, [hydrated, nodes, templateStoreId, templateFile]);

  const applyEditedFile = useCallback(async (fileId: string, nodeId?: string) => {
    const edited = await getFileRetry(fileId);
    if (!edited) return;
    const normalized = asPdfFile(edited);
    const target = nodeId
      ? nodesRef.current.find((n) => n.id === nodeId)
      : nodesRef.current.find((n) => n.storeId === fileId);
    // Prefer the node's storeId; fall back to fileId when editing in place.
    // Legacy cs-edit-* staging ids are copied onto the node storeId below.
    const storeId =
      target?.storeId ?? (fileId.startsWith("cs-edit-") ? undefined : fileId);
    if (!storeId) return;

    setNodes((prev) =>
      prev.map((n) => (n.storeId === storeId ? { ...n, file: normalized } : n)),
    );
    if (templateStoreIdRef.current === storeId) setTemplateFile(normalized);
    if (fileId !== storeId) {
      await putFile(storeId, normalized);
      void deleteFile(fileId).catch(() => undefined);
    }
    setFileRevisions((revs) => ({
      ...revs,
      [storeId]: (revs[storeId] ?? 0) + 1,
    }));
  }, []);

  useEffect(() => {
    return subscribePdfEditSaved((msg) => {
      void applyEditedFile(msg.fileId, msg.nodeId);
      setEditingNodeId(null);
    });
  }, [applyEditedFile]);

  useEffect(() => {
    const edited = searchParams.get("edited")?.trim();
    if (!edited) return;
    const nodeId = searchParams.get("nodeId")?.trim() || undefined;
    void applyEditedFile(edited, nodeId);
    setEditingNodeId(null);
    router.replace("/custom-submittal", { scroll: false });
  }, [searchParams, router, applyEditedFile]);

  async function editNode(node: PageNode) {
    setEditingNodeId(node.id);
    try {
      // Edit the shared storeId in place so Download sees burns even if the
      // BroadcastChannel notify is missed (in-memory nodes still refresh on notify).
      await putFile(node.storeId, asPdfFile(node.file));
      openPdfEditTab({
        fileId: node.storeId,
        returnTo: "/custom-submittal",
        nodeId: node.id,
        name: node.sourceName,
        page: node.pageNumber,
      }, (href) => router.push(href));
    } catch {
      setEditingNodeId(null);
    }
  }

  const loadTemplate = useCallback(async (file: File) => {
    setIsLoadingTemplate(true);
    const previousIds = new Set<string>();
    if (templateStoreIdRef.current) previousIds.add(templateStoreIdRef.current);
    for (const n of nodesRef.current) previousIds.add(n.storeId);
    try {
      const normalized = asPdfFile(file);
      const pageCount = await getPdfPageCount(normalized);
      const sourceName = normalized.name || "template.pdf";
      const storeId = `cs-doc-${crypto.randomUUID()}`;
      await putFile(storeId, normalized);
      setTemplateFile(normalized);
      setTemplateStoreId(storeId);
      setNodes(
        Array.from({ length: pageCount }, (_, idx) => ({
          id: `${crypto.randomUUID()}-tpl-${idx + 1}`,
          storeId,
          file: normalized,
          pageNumber: idx + 1,
          sourceName,
        })),
      );
      previousIds.delete(storeId);
      await deleteFileKeys([...previousIds]);
    } finally {
      setIsLoadingTemplate(false);
    }
  }, []);

  async function insertFilesAfterIndex(afterIdx: number, files: File[]) {
    setIsInserting(true);
    try {
      const merged = await mergeSelectedFiles(files);
      if (!merged) return;
      const pageCount = await getPdfPageCount(merged);
      const sourceName = merged.name || "attachment.pdf";
      const storeId = `cs-doc-${crypto.randomUUID()}`;
      await putFile(storeId, merged);
      const insertedNodes: PageNode[] = Array.from({ length: pageCount }, (_, idx) => ({
        id: `${crypto.randomUUID()}-ins-${idx + 1}`,
        storeId,
        file: merged,
        pageNumber: idx + 1,
        sourceName,
      }));

      setNodes((prev) => {
        const next = prev.slice();
        next.splice(afterIdx + 1, 0, ...insertedNodes);
        return next;
      });
    } finally {
      setIsInserting(false);
      setInsertModalOpen(false);
      setInsertAfterIndex(null);
    }
  }

  async function downloadCombinedPdf() {
    if (nodes.length === 0) return;
    setIsDownloading(true);
    const appender = new PdfPageAppender();
    try {
      const out = await PDFDocument.create();
      // Prefer IndexedDB over in-memory node.file so edits survive notify races.
      const fileByStoreId = new Map<string, File>();
      for (const n of nodes) {
        if (fileByStoreId.has(n.storeId)) continue;
        const stored = await getFile(n.storeId);
        fileByStoreId.set(n.storeId, stored ? asPdfFile(stored) : asPdfFile(n.file));
      }
      const bytesByStoreId = new Map<string, Uint8Array>();

      for (const n of nodes) {
        let bytes = bytesByStoreId.get(n.storeId);
        if (!bytes) {
          const file = fileByStoreId.get(n.storeId)!;
          bytes = await getPdfBytes(file);
          bytesByStoreId.set(n.storeId, bytes);
        }
        await appender.appendPages(out, bytes, [n.pageNumber]);
      }

      const bytes = await out.save();
      const buf = (bytes.buffer as ArrayBuffer).slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const baseName =
        templateFile?.name?.replace(/\.pdf$/i, "")?.trim() ||
        "custom-submittal";
      const safe = baseName
        .replaceAll(/[^a-z0-9-_]+/gi, "-")
        .replaceAll(/-+/g, "-")
        .replaceAll(/(^-|-$)/g, "");
      const rawFile = new File([buf], `${safe || "custom-submittal"}.pdf`, {
        type: "application/pdf",
      });
      const { file: outFile, stillOverLimit } = await compressPdfUnderMaxBytes(rawFile);
      if (stillOverLimit) {
        const mb = (outFile.size / (1024 * 1024)).toFixed(1);
        window.alert(
          `Submittal is still about ${mb} MB after maximum compression (limit 10 MB). Quality was reduced as much as possible.`,
        );
      }
      const url = URL.createObjectURL(outFile);
      const a = document.createElement("a");
      a.href = url;
      a.download = outFile.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } finally {
      await appender.destroy();
      setIsDownloading(false);
    }
  }

  function deletePageAtIndex(idx: number) {
    setNodes((prev) => {
      const removed = prev[idx];
      const next = prev.filter((_, i) => i !== idx);
      if (removed) {
        const stillUsed =
          next.some((n) => n.storeId === removed.storeId) ||
          removed.storeId === templateStoreIdRef.current;
        if (!stillUsed) void deleteFile(removed.storeId).catch(() => undefined);
      }
      return next;
    });
  }

  async function clearAll() {
    const storeIds = new Set<string>();
    if (templateStoreId) storeIds.add(templateStoreId);
    for (const n of nodes) storeIds.add(n.storeId);
    setTemplateFile(null);
    setTemplateStoreId(null);
    setNodes([]);
    setFileRevisions({});
    setIsLoadingTemplate(false);
    setIsDownloading(false);
    setIsInserting(false);
    setInsertModalOpen(false);
    setInsertAfterIndex(null);
    await removeState(CUSTOM_STORAGE_KEY).catch((err) =>
      console.error("[custom] failed to clear saved workspace", err),
    );
    const extra = (await listFileKeys()).filter(
      (id) => id.startsWith("cs-edit-") || id.startsWith("cs-doc-"),
    );
    await deleteFileKeys([...new Set([...storeIds, ...extra])]);
  }

  if (checking || !session) {
    return <AuthChecking />;
  }

  if (!hydrated) {
    return <AuthChecking />;
  }

  return (
    <>
      <div className="sg-page">
        <AppHeader active="custom" />
        <div className="sg-shell sg-shell-fluid flex min-h-0 flex-1 flex-col">
          {restoreError ? (
            <div className="sg-alert sg-alert-error mb-2">{restoreError}</div>
          ) : null}
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(15rem,min(48vw,28rem))] items-stretch gap-4">
            <div className="flex min-h-0 min-w-0 flex-col gap-2 overflow-x-auto overflow-y-auto">
            <div className="sg-panel flex flex-col gap-3">
              <div className="min-w-0">
                <h1 className="sg-title">Custom submittal</h1>
                <p className="sg-subtitle">Upload a template submittal, insert pages, then download.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void clearAll()}
                  className="sg-btn sg-btn-ghost"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={!canDownload}
                  onClick={downloadCombinedPdf}
                  className="sg-btn sg-btn-primary"
                >
                  {isDownloading ? "Preparing download…" : "Download PDF"}
                </button>
              </div>
            </div>

            <div className="sg-panel flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <label htmlFor={templateInputId} className="sg-btn sg-btn-secondary cursor-pointer">
                  Choose file
                </label>
                <input
                  id={templateInputId}
                  type="file"
                  accept="application/pdf"
                  className="sr-only"
                  onChange={async (e) => {
                    const file = e.target.files?.[0] ?? null;
                    e.target.value = "";
                    if (!file) return;
                    await loadTemplate(file);
                  }}
                />
                <div className="text-xs text-[var(--sg-muted)]">
                  {isLoadingTemplate
                    ? "Reading template…"
                    : templateFile
                      ? `Loaded: ${templateFile.name}`
                      : ""}
                </div>
              </div>
            </div>

            <div className="sg-panel">
              <CustomPageStrip
                nodes={nodes}
                editingNodeId={editingNodeId}
                canInsert={canInsert}
                onReorder={setNodes}
                onEdit={(node) => void editNode(node)}
                onRemove={deletePageAtIndex}
                onSelect={(node) => previewRef.current?.scrollToNode(node.id)}
                onInsertAfter={(idx) => {
                  setInsertAfterIndex(idx);
                  setInsertModalOpen(true);
                }}
              />
            </div>
            </div>

            <CustomSubmittalLivePreview
              ref={previewRef}
              nodes={nodes}
              revisionKey={previewRevisionKey}
              onEditNode={(node) => {
                const full = nodes.find((n) => n.id === node.id);
                if (full) void editNode(full);
              }}
              onRemoveNode={(node) => {
                const idx = nodes.findIndex((n) => n.id === node.id);
                if (idx >= 0) deletePageAtIndex(idx);
              }}
            />
          </div>
        </div>
      </div>

      <UploadModal
        open={insertModalOpen}
        title="Insert Document(s)"
        subtitle="Upload one or more documents."
        confirmText="Insert"
        busyText="Inserting…"
        isBusy={isInserting}
        onClose={() => {
          if (isInserting) return;
          setInsertModalOpen(false);
          setInsertAfterIndex(null);
        }}
        onConfirm={async (files) => {
          const idx = insertAfterIndex;
          if (idx === null) return;
          await insertFilesAfterIndex(idx, files);
        }}
      />
    </>
  );
}
