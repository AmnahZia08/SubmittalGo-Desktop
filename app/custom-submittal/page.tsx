"use client";

import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PDFDocument } from "pdf-lib";
import { BrandMark } from "../components/Brand";
import { PdfThumb } from "../components/PdfThumb";
import { EditIcon, TrashIcon } from "../components/ActionIcons";
import { CustomSubmittalLivePreview } from "../components/CustomSubmittalLivePreview";
import {
  fetchCompanyDocuments,
  loadCompanyDocument,
  type CompanyDocument,
} from "../lib/companyDocuments";
import { deleteFile, getFile, putFile } from "../lib/fileStore";
import { mergePdfFiles, PdfPageAppender } from "../lib/pdf/appendPdfPages";
import { compressPdfUnderMaxBytes } from "../lib/pdf/compressPdf";
import { openPdfEditTab, subscribePdfEditSaved } from "../lib/pdf/pdfEditNav";

function PageLoading() {
  return (
    <div className="sg-page">
      <div className="sg-shell flex flex-1 items-center justify-center">
        <div className="sg-checking text-sm text-[var(--sg-muted)]">Loading…</div>
      </div>
    </div>
  );
}
const CUSTOM_STORAGE_KEY = "cs_submittal_v1";

type PageNode = {
  id: string;
  /** IndexedDB key for the shared source PDF. */
  storeId: string;
  file: File;
  pageNumber: number; // 1-based
  sourceName: string;
};

type PersistedNode = {
  id: string;
  storeId: string;
  pageNumber: number;
  sourceName: string;
};

type PersistedCustomSubmittal = {
  templateStoreId: string | null;
  templateName: string | null;
  nodes: PersistedNode[];
};

async function getPdfPageCount(file: File): Promise<number> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

async function mergeSelectedFiles(files: File[]): Promise<File | null> {
  if (files.length === 0) return null;
  if (files.length === 1) return files[0] ?? null;

  const pdfs = files.filter((f) => f.type === "application/pdf");
  if (pdfs.length !== files.length) return files[0] ?? null;

  const mergedBytes = await mergePdfFiles(pdfs);
  const mergedBuf = mergedBytes.buffer.slice(
    mergedBytes.byteOffset,
    mergedBytes.byteOffset + mergedBytes.byteLength,
  ) as ArrayBuffer;
  const baseName = pdfs[0]?.name?.replace(/\.pdf$/i, "") || "merged";
  const mergedName = `${baseName}-merged-${pdfs.length}.pdf`;
  return new File([mergedBuf], mergedName, {
    type: "application/pdf",
    lastModified: Date.now(),
  });
}

function InsertControl({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="mx-2 flex h-[210px] items-center justify-center">
      <div className="h-px flex-1 bg-[var(--sg-line)]" />
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="sg-btn sg-btn-secondary sg-btn-icon mx-2 shrink-0 rounded-full"
        aria-label="Insert document here"
        title="Insert document here"
      >
        +
      </button>
      <div className="h-px flex-1 bg-[var(--sg-line)]" />
    </div>
  );
}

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
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [companyDocuments, setCompanyDocuments] = useState<CompanyDocument[]>([]);
  const [companyDocKeys, setCompanyDocKeys] = useState<string[]>([]);
  const [isLoadingCompanyDoc, setIsLoadingCompanyDoc] = useState(false);
  const [isLoadingList, setIsLoadingList] = useState(false);

  useEffect(() => {
    if (!open) {
      setSelectedFiles([]);
      setCompanyDocKeys([]);
      setIsLoadingCompanyDoc(false);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }

    let cancelled = false;
    setIsLoadingList(true);
    void (async () => {
      try {
        const docs = await fetchCompanyDocuments();
        if (!cancelled) setCompanyDocuments(docs);
      } catch {
        if (!cancelled) setCompanyDocuments([]);
      } finally {
        if (!cancelled) setIsLoadingList(false);
      }
    })();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelled = true;
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  async function applyCompanyDocuments(keys: string[]) {
    setCompanyDocKeys(keys);
    if (keys.length === 0) {
      setSelectedFiles([]);
      return;
    }

    const docs = keys
      .map((key) => companyDocuments.find((entry) => entry.fileName === key))
      .filter((doc): doc is CompanyDocument => Boolean(doc));
    if (docs.length === 0) return;

    try {
      setIsLoadingCompanyDoc(true);
      const files: File[] = [];
      for (const doc of docs) {
        files.push(await loadCompanyDocument(doc));
      }
      setSelectedFiles(files);
      if (inputRef.current) inputRef.current.value = "";
    } catch {
      setSelectedFiles([]);
      setCompanyDocKeys([]);
    } finally {
      setIsLoadingCompanyDoc(false);
    }
  }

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
          <div>
            <div className="sg-label" id={`${fileInputId}-company-doc-label`}>
              Company documents
            </div>
            <p className="mt-1 text-xs text-[var(--sg-muted)]">
              Select one or more documents.
            </p>
            <div
              role="group"
              aria-labelledby={`${fileInputId}-company-doc-label`}
              className="mt-1 max-h-48 min-h-[7rem] w-full space-y-0.5 overflow-y-auto rounded-[0.9rem] border border-[var(--sg-line)] bg-white/70 p-2"
            >
              {isLoadingList ? (
                <div className="px-1 py-1 text-sm text-[var(--sg-muted)]">Loading documents…</div>
              ) : companyDocuments.length === 0 ? (
                <div className="px-1 py-1 text-sm text-[var(--sg-muted)]">No company documents</div>
              ) : (
                companyDocuments.map((doc) => {
                  const checked = companyDocKeys.includes(doc.fileName);
                  return (
                    <label
                      key={doc.fileName}
                      className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-black/[0.03]"
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 shrink-0 accent-[var(--sg-accent)]"
                        checked={checked}
                        disabled={isBusy || isLoadingCompanyDoc}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...companyDocKeys, doc.fileName]
                            : companyDocKeys.filter((k) => k !== doc.fileName);
                          void applyCompanyDocuments(next);
                        }}
                      />
                      <span className="min-w-0 truncate">{doc.label}</span>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <div>
            <label className="sg-label" htmlFor={fileInputId}>
              Or upload files
            </label>
            <input
              id={fileInputId}
              ref={inputRef}
              type="file"
              accept="application/pdf"
              multiple
              className="block w-full text-sm file:mr-4 file:rounded-[0.9rem] file:border-0 file:bg-[var(--sg-accent)] file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:opacity-90"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                setSelectedFiles(files);
                setCompanyDocKeys([]);
              }}
            />
            <div className="mt-2 text-xs text-[var(--sg-muted)]">
              {isLoadingCompanyDoc
                ? companyDocKeys.length > 1
                  ? "Loading documents…"
                  : "Loading document…"
                : selectedFiles.length > 0
                  ? `${selectedFiles.length} file${selectedFiles.length === 1 ? "" : "s"} selected${
                      selectedFiles[0] ? `: ${selectedFiles[0].name}` : ""
                    }`
                  : "No document selected"}
            </div>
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
            disabled={isBusy || isLoadingCompanyDoc || selectedFiles.length === 0}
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
    <Suspense fallback={<PageLoading />}>
      <CustomSubmittalInner />
    </Suspense>
  );
}

function CustomSubmittalInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [templateStoreId, setTemplateStoreId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<PageNode[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [isLoadingTemplate, setIsLoadingTemplate] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [fileRevisions, setFileRevisions] = useState<Record<string, number>>({});

  const [insertModalOpen, setInsertModalOpen] = useState(false);
  const [insertAfterIndex, setInsertAfterIndex] = useState<number | null>(null);
  const [isInserting, setIsInserting] = useState(false);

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
        const raw = localStorage.getItem(CUSTOM_STORAGE_KEY);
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
          if (file) fileCache.set(storeId, file);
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
      } catch {
        // Ignore corrupt storage and start fresh.
      } finally {
        if (!cancelled) setHydrated(true);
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
    localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(payload));
  }, [hydrated, nodes, templateStoreId, templateFile]);

  const applyEditedFile = useCallback(async (fileId: string, nodeId?: string) => {
    const edited = await getFile(fileId);
    if (!edited) return;

    let storeIdToBump: string | null = null;
    setNodes((prev) => {
      const target = nodeId ? prev.find((n) => n.id === nodeId) : undefined;
      if (!target) return prev;
      storeIdToBump = target.storeId;
      return prev.map((n) => (n.storeId === target.storeId ? { ...n, file: edited } : n));
    });

    if (storeIdToBump) {
      const storeId = storeIdToBump;
      await putFile(storeId, edited);
      setFileRevisions((revs) => ({
        ...revs,
        [storeId]: (revs[storeId] ?? 0) + 1,
      }));
    }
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
    const stagingId = `cs-edit-${node.id}`;
    setEditingNodeId(node.id);
    try {
      await putFile(stagingId, node.file);
      openPdfEditTab({
        fileId: stagingId,
        returnTo: "/custom-submittal",
        nodeId: node.id,
        name: node.sourceName,
        page: node.pageNumber,
      });
    } catch {
      setEditingNodeId(null);
    }
  }

  const loadTemplate = useCallback(async (file: File) => {
    setIsLoadingTemplate(true);
    try {
      const pageCount = await getPdfPageCount(file);
      const sourceName = file.name || "template.pdf";
      const storeId = `cs-doc-${crypto.randomUUID()}`;
      await putFile(storeId, file);
      setTemplateFile(file);
      setTemplateStoreId(storeId);
      setNodes(
        Array.from({ length: pageCount }, (_, idx) => ({
          id: `${crypto.randomUUID()}-tpl-${idx + 1}`,
          storeId,
          file,
          pageNumber: idx + 1,
          sourceName,
        })),
      );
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
    setNodes((prev) => prev.filter((_, i) => i !== idx));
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
    localStorage.removeItem(CUSTOM_STORAGE_KEY);
    await Promise.all([...storeIds].map((id) => deleteFile(id).catch(() => undefined)));
  }

  if (!hydrated) {
    return <PageLoading />;
  }

  return (
    <>
      <div className="sg-page">
        <div className="sg-shell sg-shell-fluid flex min-h-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(15rem,min(48vw,28rem))] items-stretch gap-4">
            <div className="sg-panel min-h-0 min-w-0 overflow-x-auto overflow-y-auto">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <BrandMark href="/submittal-go" />
                <h1 className="sg-title mt-5">Custom Submittal</h1>
                <p className="sg-subtitle">Upload a template submittal, insert pages, then download.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link href="/submittal-go" className="sg-btn sg-btn-secondary h-10">
                  Back
                </Link>
                <button
                  type="button"
                  onClick={() => void clearAll()}
                  className="sg-btn sg-btn-secondary h-10"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="sg-divider" />

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <input
                type="file"
                accept="application/pdf"
                className="block w-full text-sm file:mr-4 file:rounded-[0.9rem] file:border-0 file:bg-[var(--sg-accent)] file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:opacity-90"
                onChange={async (e) => {
                  const file = e.target.files?.[0] ?? null;
                  if (!file) return;
                  await loadTemplate(file);
                }}
              />
              <button
                type="button"
                disabled={!canDownload}
                onClick={downloadCombinedPdf}
                className="sg-btn sg-btn-primary shrink-0"
              >
                {isDownloading ? "Preparing download…" : "Download submittal"}
              </button>
            </div>
            <div className="mt-2 text-xs text-[var(--sg-muted)]">
              {isLoadingTemplate
                ? "Reading template…"
                : templateFile
                  ? `Loaded: ${templateFile.name}`
                  : ""}
            </div>

            <div className="mt-8">
              {nodes.length === 0 ? (
                <div className="sg-empty">Attach a template submittal to see page thumbnails.</div>
              ) : (
                <div className="mt-2 flex flex-wrap items-start">
                  {nodes.map((n, idx) => (
                    <div key={n.id} className="flex items-start">
                      <div className="flex flex-col">
                        <div className="group relative">
                          <PdfThumb
                            file={n.file}
                            pageNumber={n.pageNumber}
                            width={130}
                            showPageLabel
                            className="rounded-[1rem] border border-[var(--sg-line)] bg-white p-2 shadow-sm"
                          />
                          <div className="pointer-events-none absolute inset-0 rounded-[1rem] bg-[color-mix(in_oklab,var(--sg-ink)_0%,transparent)] transition-colors group-hover:bg-[color-mix(in_oklab,var(--sg-ink)_8%,transparent)]" />
                          <div className="absolute right-2 top-2 hidden gap-1 group-hover:flex">
                            <button
                              type="button"
                              disabled={editingNodeId === n.id}
                              onClick={() => void editNode(n)}
                              className="sg-icon-action rounded-full shadow-sm"
                              aria-label={`Edit page ${idx + 1}`}
                              title="Edit"
                            >
                              <EditIcon />
                            </button>
                            <button
                              type="button"
                              onClick={() => deletePageAtIndex(idx)}
                              className="sg-icon-action sg-icon-action-danger rounded-full shadow-sm"
                              aria-label={`Remove page ${idx + 1}`}
                              title="Remove page"
                            >
                              <TrashIcon />
                            </button>
                          </div>
                        </div>
                        <div className="mt-2 max-w-[150px] truncate text-[11px] text-[var(--sg-muted)]">
                          {n.sourceName}
                        </div>
                      </div>

                      <InsertControl
                        disabled={!canInsert}
                        onClick={() => {
                          setInsertAfterIndex(idx);
                          setInsertModalOpen(true);
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
            </div>

            <CustomSubmittalLivePreview
              nodes={nodes}
              revisionKey={previewRevisionKey}
              onEditNode={(node) => {
                const full = nodes.find((n) => n.id === node.id);
                if (full) void editNode(full);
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
