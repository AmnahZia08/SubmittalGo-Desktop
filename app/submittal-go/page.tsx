"use client";

import { Suspense, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { deleteFile, putFile } from "../lib/fileStore";
import {
  generateSubmittalPdf,
  type AttachmentRow,
  type ProjectDetailRow,
} from "../lib/pdf/generateSubmittalPdf";
import { mergePdfFiles } from "../lib/pdf/appendPdfPages";
import { compressPdfUnderMaxBytes } from "../lib/pdf/compressPdf";
import { openPdfEditTab, subscribePdfEditSaved } from "../lib/pdf/pdfEditNav";
import { BrandMark } from "../components/Brand";
import { AttachmentThumb } from "../components/AttachmentThumb";
import { PdfThumb } from "../components/PdfThumb";
import { EditIcon, TrashIcon } from "../components/ActionIcons";
import { SubmittalLivePreview } from "../components/SubmittalLivePreview";
import {
  fetchCompanyDocuments,
  loadCompanyDocument,
  type CompanyDocument,
} from "../lib/companyDocuments";

function PageLoading() {
  return (
    <div className="sg-page">
      <div className="sg-shell flex flex-1 items-center justify-center">
        <div className="sg-checking text-sm text-[var(--sg-muted)]">Loading…</div>
      </div>
    </div>
  );
}

const ATTACHMENTS_STORAGE_KEY = "sm_attachments_v1";
const PROJECT_DETAILS_STORAGE_KEY = "sm_project_details_v1";

type ProjectDetailRowState = ProjectDetailRow & { id: string };

function newDetailRow(): ProjectDetailRowState {
  return { id: crypto.randomUUID(), label: "", value: "" };
}

function parseAttachments(raw: string | null): AttachmentRow[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed.flatMap((row: unknown) => {
      if (!row || typeof row !== "object") return [];
      const r = row as Record<string, unknown>;
      const id =
        typeof r.id === "string" && r.id.trim().length > 0 ? r.id : crypto.randomUUID();
      const name = typeof r.name === "string" ? r.name : "";
      const status: AttachmentRow["status"] = r.status === "na" ? "na" : "attached";

      const storedFileName =
        typeof r.storedFileName === "string" ? r.storedFileName : undefined;
      const storedFileType =
        typeof r.storedFileType === "string" ? r.storedFileType : undefined;
      const storedFileSize =
        typeof r.storedFileSize === "number" ? r.storedFileSize : undefined;
      const storedFileLastModified =
        typeof r.storedFileLastModified === "number"
          ? r.storedFileLastModified
          : undefined;

      return [
        {
          id,
          name,
          status,
          storedFileName,
          storedFileType,
          storedFileSize,
          storedFileLastModified,
        } satisfies AttachmentRow,
      ];
    });
  } catch {
    return [];
  }
}

function parseProjectDetails(raw: string | null): ProjectDetailRowState[] {
  if (!raw) return [newDetailRow()];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [newDetailRow()];

    const rows = parsed.flatMap((row: unknown) => {
      if (!row || typeof row !== "object") return [];
      const r = row as Record<string, unknown>;
      const id =
        typeof r.id === "string" && r.id.trim().length > 0 ? r.id : crypto.randomUUID();
      const label = typeof r.label === "string" ? r.label : "";
      const value = typeof r.value === "string" ? r.value : "";
      return [{ id, label, value } satisfies ProjectDetailRowState];
    });

    return rows.length > 0 ? rows : [newDetailRow()];
  } catch {
    return [newDetailRow()];
  }
}

async function mergeSelectedFiles(files: FileList | File[]): Promise<File | null> {
  const list = Array.from(files);
  if (list.length === 0) return null;
  if (list.length === 1) return list[0] ?? null;

  const pdfs = list.filter((f) => f.type === "application/pdf");
  if (pdfs.length !== list.length) {
    // If non-PDF files slip through, keep behavior predictable by falling back to the first file.
    return list[0] ?? null;
  }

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

export default function SubmittalMakerPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <SubmittalMakerInner />
    </Suspense>
  );
}

function SubmittalMakerInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [thumbRevisions, setThumbRevisions] = useState<Record<string, number>>({});

  const [attachments, setAttachments] = useState<AttachmentRow[]>([]);
  const [isAddingAttachment, setIsAddingAttachment] = useState(false);
  const [addingAfterId, setAddingAfterId] = useState<string | null>(null);
  const [newAttachmentName, setNewAttachmentName] = useState("");
  const [newAttachmentAttached, setNewAttachmentAttached] = useState(true);
  const [newAttachmentFile, setNewAttachmentFile] = useState<File | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  const [projectDetails, setProjectDetails] = useState<ProjectDetailRowState[]>([]);

  useEffect(() => {
    setAttachments(parseAttachments(localStorage.getItem(ATTACHMENTS_STORAGE_KEY)));
    setProjectDetails(parseProjectDetails(localStorage.getItem(PROJECT_DETAILS_STORAGE_KEY)));
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    localStorage.setItem(ATTACHMENTS_STORAGE_KEY, JSON.stringify(attachments));
  }, [attachments, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    localStorage.setItem(PROJECT_DETAILS_STORAGE_KEY, JSON.stringify(projectDetails));
  }, [projectDetails, hydrated]);

  function bumpThumbRevision(fileId: string) {
    setThumbRevisions((prev) => ({
      ...prev,
      [fileId]: (prev[fileId] ?? 0) + 1,
    }));
  }

  useEffect(() => {
    return subscribePdfEditSaved((msg) => {
      bumpThumbRevision(msg.fileId);
    });
  }, []);

  useEffect(() => {
    const edited = searchParams.get("edited")?.trim();
    if (!edited) return;
    bumpThumbRevision(edited);
    router.replace("/submittal-go", { scroll: false });
  }, [searchParams, router]);

  function editAttachment(row: AttachmentRow) {
    if (row.status !== "attached") return;
    openPdfEditTab({
      fileId: row.id,
      returnTo: "/submittal-go",
      name: row.name || row.storedFileName || "Attachment",
    });
  }

  const addFormCanSave = useMemo(() => {
    if (!newAttachmentName.trim()) return false;
    if (!newAttachmentAttached) return true;
    return !!newAttachmentFile;
  }, [newAttachmentAttached, newAttachmentFile, newAttachmentName]);

  const previewDetails = useMemo(
    () => projectDetails.map(({ label, value }) => ({ label, value })),
    [projectDetails],
  );

  const previewRevisionKey = useMemo(
    () =>
      Object.entries(thumbRevisions)
        .map(([id, rev]) => `${id}:${rev}`)
        .join("|"),
    [thumbRevisions],
  );

  async function saveNewAttachment() {
    const name = newAttachmentName.trim();
    if (!name) return;

    const id = crypto.randomUUID();
    let nextRow: AttachmentRow;

    if (newAttachmentAttached) {
      const file = newAttachmentFile;
      if (!file) return;
      await putFile(id, file);
      nextRow = {
        id,
        name,
        status: "attached",
        storedFileName: file.name,
        storedFileType: file.type,
        storedFileSize: file.size,
        storedFileLastModified: file.lastModified,
      };
    } else {
      nextRow = { id, name, status: "na" };
    }

    setAttachments((prev) => {
      if (!addingAfterId) return [...prev, nextRow];
      const index = prev.findIndex((row) => row.id === addingAfterId);
      if (index < 0) return [...prev, nextRow];
      const copy = prev.slice();
      copy.splice(index + 1, 0, nextRow);
      return copy;
    });

    resetAddAttachmentForm();
  }

  function resetAddAttachmentForm() {
    setIsAddingAttachment(false);
    setAddingAfterId(null);
    setNewAttachmentName("");
    setNewAttachmentAttached(true);
    setNewAttachmentFile(null);
  }

  function openAddAttachment(afterId: string | null = null) {
    setAddingAfterId(afterId);
    setIsAddingAttachment(true);
  }

  async function removeAttachment(id: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    if (addingAfterId === id) resetAddAttachmentForm();
    await deleteFile(id);
  }

  if (!hydrated) {
    return <PageLoading />;
  }

  return (
    <div className="sg-page">
      <div className="sg-shell sg-shell-fluid flex min-h-0 flex-1 flex-col">
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(15rem,min(48vw,28rem))] items-stretch gap-4">
          <div className="sg-panel min-h-0 min-w-0 overflow-x-auto overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <BrandMark />
            <div className="flex items-center gap-2">
              <Link href="/custom-submittal" className="sg-btn sg-btn-secondary h-10">
                Custom submittal
              </Link>
            </div>
          </div>

          <div className="sg-divider" />

        <div>
          <h2 className="sg-section-title">Project details</h2>

          <div className="mt-4 space-y-3">
            {projectDetails.map((row, index) => {
              const isLast = index === projectDetails.length - 1;
              return (
              <div key={row.id} className="group/detail">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                  <input
                    aria-label="Company name"
                    value={row.label}
                    onChange={(e) =>
                      setProjectDetails((prev) =>
                        prev.map((r) =>
                          r.id === row.id ? { ...r, label: e.target.value } : r,
                        ),
                      )
                    }
                    placeholder="Company Name"
                    className="sg-input sm:max-w-[40%]"
                  />
                  <input
                    aria-label="Company value"
                    value={row.value}
                    onChange={(e) =>
                      setProjectDetails((prev) =>
                        prev.map((r) =>
                          r.id === row.id ? { ...r, value: e.target.value } : r,
                        ),
                      )
                    }
                    placeholder="Kangaroo Plastics"
                    className="sg-input"
                  />
                  {projectDetails.length > 1 ? (
                    <button
                      type="button"
                      onClick={() =>
                        setProjectDetails((prev) => prev.filter((r) => r.id !== row.id))
                      }
                      className="sg-icon-action sg-icon-action-danger h-11 w-11 shrink-0"
                      aria-label="Remove row"
                      title="Remove"
                    >
                      <TrashIcon />
                    </button>
                  ) : null}
                </div>

                <div
                  className={
                    isLast
                      ? "grid grid-rows-[1fr]"
                      : "grid grid-rows-[0fr] transition-[grid-template-rows] duration-150 ease-out group-hover/detail:grid-rows-[1fr] focus-within:grid-rows-[1fr]"
                  }
                >
                  <div className="overflow-hidden">
                    <div className="flex justify-end pt-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setProjectDetails((prev) => {
                            const index = prev.findIndex((r) => r.id === row.id);
                            if (index < 0) return [...prev, newDetailRow()];
                            const copy = prev.slice();
                            copy.splice(index + 1, 0, newDetailRow());
                            return copy;
                          })
                        }
                        className="sg-btn sg-btn-secondary sg-btn-icon"
                        aria-label="Add project detail row below"
                        title="Add row below"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        </div>

        <div className="mt-10">
          <h2 className="sg-section-title">Attachments</h2>

          {isAddingAttachment && addingAfterId === null ? (
            <AttachmentAddRow
              name={newAttachmentName}
              setName={setNewAttachmentName}
              attached={newAttachmentAttached}
              setAttached={(v) => {
                setNewAttachmentAttached(v);
                if (!v) setNewAttachmentFile(null);
              }}
              file={newAttachmentFile}
              setFile={setNewAttachmentFile}
              canSave={addFormCanSave}
              onSave={saveNewAttachment}
              onCancel={resetAddAttachmentForm}
            />
          ) : null}

          <div className="mt-4 space-y-2">
            {attachments.length === 0 && !(isAddingAttachment && addingAfterId === null) ? (
              <button
                type="button"
                onClick={() => openAddAttachment(null)}
                className="sg-empty w-full cursor-pointer text-left transition-colors hover:text-[var(--sg-ink)]"
              >
                Click{" "}
                <span className="font-semibold text-[var(--sg-accent)] underline-offset-2 hover:underline">
                  here
                </span>{" "}
                to add files.
              </button>
            ) : attachments.length === 0 ? null : (
              attachments.map((row, index) => {
                const isLast = index === attachments.length - 1;
                return (
                <div key={row.id} className="group/attachment">
                  <div className="sg-list-item flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-center gap-3">
                      <AttachmentThumb
                        attachmentId={row.id}
                        status={row.status}
                        revision={thumbRevisions[row.id] ?? 0}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold">{row.name}</div>
                        <div className="mt-1 text-xs text-[var(--sg-muted)]">
                          {row.status === "na"
                            ? "NA"
                            : row.storedFileName
                              ? `Attached: ${row.storedFileName}`
                              : "Attached"}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {row.status === "attached" ? (
                        <button
                          type="button"
                          onClick={() => editAttachment(row)}
                          className="sg-icon-action"
                          aria-label="Edit"
                          title="Edit"
                        >
                          <EditIcon />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => removeAttachment(row.id)}
                        className="sg-icon-action sg-icon-action-danger"
                        aria-label="Remove"
                        title="Remove"
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </div>

                  <div
                    className={
                      isLast
                        ? "grid grid-rows-[1fr]"
                        : "grid grid-rows-[0fr] transition-[grid-template-rows] duration-150 ease-out group-hover/attachment:grid-rows-[1fr] focus-within:grid-rows-[1fr]"
                    }
                  >
                    <div className="overflow-hidden">
                      <div className="flex justify-end pt-1.5">
                        <button
                          type="button"
                          onClick={() => openAddAttachment(row.id)}
                          className="sg-btn sg-btn-secondary sg-btn-icon"
                          aria-label="Add attachment below"
                          title="Add attachment below"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>

                  {isAddingAttachment && addingAfterId === row.id ? (
                    <AttachmentAddRow
                      name={newAttachmentName}
                      setName={setNewAttachmentName}
                      attached={newAttachmentAttached}
                      setAttached={(v) => {
                        setNewAttachmentAttached(v);
                        if (!v) setNewAttachmentFile(null);
                      }}
                      file={newAttachmentFile}
                      setFile={setNewAttachmentFile}
                      canSave={addFormCanSave}
                      onSave={saveNewAttachment}
                      onCancel={resetAddAttachmentForm}
                    />
                  ) : null}
                </div>
                );
              })
            )}
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
          <button
            type="button"
            disabled={isGenerating}
            onClick={async () => {
              try {
                setIsGenerating(true);
                const pdfRows: ProjectDetailRow[] = projectDetails.map(({ label, value }) => ({
                  label,
                  value,
                }));
                const bytes = await generateSubmittalPdf({
                  projectDetails: pdfRows,
                  attachments,
                });
                const buf = (bytes.buffer as ArrayBuffer).slice(
                  bytes.byteOffset,
                  bytes.byteOffset + bytes.byteLength,
                );
                const projectLabelRow = pdfRows.find(
                  (r) => r.label.trim().toLowerCase() === "project",
                );
                const nameSource =
                  projectLabelRow?.value.trim() ||
                  pdfRows.map((r) => r.value.trim()).find((v) => v.length > 0) ||
                  "submittal";
                const safeProject = nameSource
                  .replaceAll(/[^a-z0-9-_]+/gi, "-")
                  .replaceAll(/-+/g, "-")
                  .replaceAll(/(^-|-$)/g, "");
                const rawFile = new File([buf], `${safeProject || "submittal"}.pdf`, {
                  type: "application/pdf",
                });
                const { file: outFile, stillOverLimit } =
                  await compressPdfUnderMaxBytes(rawFile);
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
                setIsGenerating(false);
              }
            }}
            className="sg-btn sg-btn-primary"
          >
            {isGenerating ? "Generating submittal…" : "Generate submittal"}
          </button>
        </div>
          </div>

          <SubmittalLivePreview
            projectDetails={previewDetails}
            attachments={attachments}
            revisionKey={previewRevisionKey}
          />
        </div>
      </div>
    </div>
  );
}

function AttachmentAddRow({
  name,
  setName,
  attached,
  setAttached,
  file,
  setFile,
  canSave,
  onSave,
  onCancel,
}: {
  name: string;
  setName: (v: string) => void;
  attached: boolean;
  setAttached: (v: boolean) => void;
  file: File | null;
  setFile: (f: File | null) => void;
  canSave: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const fileInputId = useId();
  const [isMerging, setIsMerging] = useState(false);
  const [companyDocuments, setCompanyDocuments] = useState<CompanyDocument[]>([]);
  const [companyDocKeys, setCompanyDocKeys] = useState<string[]>([]);
  const [isLoadingCompanyDoc, setIsLoadingCompanyDoc] = useState(false);
  const [isLoadingList, setIsLoadingList] = useState(true);
  const hasFile = !!file;

  useEffect(() => {
    let cancelled = false;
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
    return () => {
      cancelled = true;
    };
  }, []);

  async function applyCompanyDocuments(keys: string[]) {
    setCompanyDocKeys(keys);
    if (keys.length === 0) {
      setFile(null);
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
      const merged = await mergeSelectedFiles(files);
      setFile(merged);
      setAttached(true);
      if (docs.length === 1) {
        setName(docs[0]!.label);
      } else if (!name.trim()) {
        setName(`${docs[0]!.label} (+${docs.length - 1})`);
      }
    } catch {
      setFile(null);
      setCompanyDocKeys([]);
    } finally {
      setIsLoadingCompanyDoc(false);
    }
  }

  return (
    <div className="mt-4 rounded-[1rem] border border-[var(--sg-line)] bg-white/60 p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
        <div className="sm:col-span-3">
          <div className="sg-label" id={`${fileInputId}-company-doc-label`}>
            Company documents
          </div>
          <p className="mt-1 text-xs text-[var(--sg-muted)]">
            Select one or more documents (they will be merged into one attachment).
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
                      disabled={isLoadingCompanyDoc}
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

        <div className="sm:col-span-2">
          <label className="sg-label">File name</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sg-input"
            placeholder="e.g. Product data sheet"
          />
        </div>

        {!hasFile ? (
          <div className="flex h-11 items-center gap-2 rounded-[0.9rem] border border-[var(--sg-line)] bg-white px-3 text-sm">
            <input
              id={`${fileInputId}-attached`}
              type="checkbox"
              checked={attached}
              onChange={(e) => setAttached(e.target.checked)}
              className="h-4 w-4 accent-[var(--sg-accent)]"
            />
            <label
              htmlFor={`${fileInputId}-attached`}
              className="select-none text-sm text-[var(--sg-ink)]"
            >
              Attached (unchecked = NA)
            </label>
          </div>
        ) : null}

        {attached || hasFile ? (
          <div className="sm:col-span-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              {file ? <PdfThumb file={file} width={72} /> : null}
              <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
                <label htmlFor={fileInputId} className="sg-btn sg-btn-primary h-10 cursor-pointer">
                  Select file
                </label>
                <input
                  id={fileInputId}
                  type="file"
                  className="hidden"
                  accept="application/pdf"
                  multiple
                  onChange={async (e) => {
                    const files = e.target.files;
                    if (!files || files.length === 0) {
                      setFile(null);
                      setCompanyDocKeys([]);
                      return;
                    }
                    try {
                      if (files.length > 1) setIsMerging(true);
                      const merged = await mergeSelectedFiles(files);
                      setFile(merged);
                      setCompanyDocKeys([]);
                      setAttached(true);
                      if (merged && !name.trim()) {
                        setName(merged.name.replace(/\.pdf$/i, ""));
                      }
                    } finally {
                      setIsMerging(false);
                    }
                  }}
                />
                <div className="min-w-0 text-xs text-[var(--sg-muted)]">
                  {isLoadingCompanyDoc ? (
                    companyDocKeys.length > 1 ? "Loading & merging documents…" : "Loading document…"
                  ) : isMerging ? (
                    "Merging files…"
                  ) : file ? (
                    <span className="truncate">
                      {file.name}
                      {companyDocKeys.length > 1
                        ? ` (${companyDocKeys.length} company docs)`
                        : ""}
                    </span>
                  ) : (
                    "No file selected"
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onCancel} className="sg-btn sg-btn-secondary h-10">
          Cancel
        </button>
        <button
          type="button"
          disabled={!canSave || isLoadingCompanyDoc}
          onClick={onSave}
          className="sg-btn sg-btn-primary h-10"
        >
          Add
        </button>
      </div>
    </div>
  );
}

