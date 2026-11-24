"use client";

import { Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { deleteFile, getFile, putFile } from "../lib/fileStore";
import {
  generateSubmittalPdf,
  type AttachmentRow,
  type ProjectDetailRow,
} from "../lib/pdf/generateSubmittalPdf";
import { compressPdfUnderMaxBytes } from "../lib/pdf/compressPdf";
import { persistCustomSubmittalFromFile } from "../lib/customSubmittalStore";
import { asPdfFile, mergeSelectedFiles, removePdfPages } from "../lib/pdf/pdfFiles";
import {
  openPdfEditTab,
  CUSTOM_INDEX_FILE_ID,
  PREVIEW_EDIT_FILE_ID,
  subscribePdfEditSaved,
} from "../lib/pdf/pdfEditNav";
import { AppHeader } from "../components/AppHeader";
import { AttachmentList } from "../components/AttachmentList";
import { PdfThumb } from "../components/PdfThumb";
import { RowInsertRule } from "../components/RowInsertRule";
import { TrashIcon } from "../components/ActionIcons";
import { CompanyDocumentsPicker } from "../components/CompanyDocumentsPicker";
import {
  SubmittalLivePreview,
  type SubmittalLivePreviewHandle,
} from "../components/SubmittalLivePreview";
import { AuthChecking, useRequireSession } from "../lib/auth/useRequireSession";
import { isPdfFile } from "../lib/companyDocuments";

const ATTACHMENTS_STORAGE_KEY = "sm_attachments_v1";
const PROJECT_DETAILS_STORAGE_KEY = "sm_project_details_v1";
const CUSTOM_INDEX_STORAGE_KEY = "sm_custom_index_v1";

type CustomIndexMeta = {
  name: string;
  size: number;
  lastModified: number;
};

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
        typeof r.id === "string" && r.id.trim().length > 0
          ? r.id
          : crypto.randomUUID();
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
          hideHeading: r.hideHeading === true,
          remarks: typeof r.remarks === "string" ? r.remarks : undefined,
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
        typeof r.id === "string" && r.id.trim().length > 0
          ? r.id
          : crypto.randomUUID();
      const label = typeof r.label === "string" ? r.label : "";
      const value = typeof r.value === "string" ? r.value : "";
      return [{ id, label, value } satisfies ProjectDetailRowState];
    });

    return rows.length > 0 ? rows : [newDetailRow()];
  } catch {
    return [newDetailRow()];
  }
}

function parseCustomIndexMeta(raw: string | null): CustomIndexMeta | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const r = parsed as Record<string, unknown>;
    if (typeof r.name !== "string" || typeof r.size !== "number") return null;
    return {
      name: r.name,
      size: r.size,
      lastModified: typeof r.lastModified === "number" ? r.lastModified : 0,
    };
  } catch {
    return null;
  }
}

export default function SubmittalMakerPage() {
  return (
    <Suspense fallback={<AuthChecking />}>
      <SubmittalMakerInner />
    </Suspense>
  );
}

function SubmittalMakerInner() {
  const { session, checking } = useRequireSession();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [thumbRevisions, setThumbRevisions] = useState<Record<string, number>>({});
  const [hydrated, setHydrated] = useState(false);

  // Defaults only — localStorage is loaded after mount to avoid SSR hydration mismatches.
  const [attachments, setAttachments] = useState<AttachmentRow[]>([]);
  const [isAddingAttachment, setIsAddingAttachment] = useState(false);
  const [addingAfterId, setAddingAfterId] = useState<string | null>(null);
  const [newAttachmentName, setNewAttachmentName] = useState("");
  const [newAttachmentRemarks, setNewAttachmentRemarks] = useState("");
  const [newAttachmentAttached, setNewAttachmentAttached] = useState(true);
  const [newAttachmentFile, setNewAttachmentFile] = useState<File | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isOpeningCustom, setIsOpeningCustom] = useState(false);
  const [customIndexMeta, setCustomIndexMeta] = useState<CustomIndexMeta | null>(null);
  const [customIndexFile, setCustomIndexFile] = useState<File | null>(null);
  const customIndexInputId = useId();
  const [previewEditTick, setPreviewEditTick] = useState(0);
  const previewRef = useRef<SubmittalLivePreviewHandle>(null);
  const [projectDetails, setProjectDetails] = useState<ProjectDetailRowState[]>([
    newDetailRow(),
  ]);

  useEffect(() => {
    setAttachments(parseAttachments(localStorage.getItem(ATTACHMENTS_STORAGE_KEY)));
    setProjectDetails(parseProjectDetails(localStorage.getItem(PROJECT_DETAILS_STORAGE_KEY)));
    setCustomIndexMeta(parseCustomIndexMeta(localStorage.getItem(CUSTOM_INDEX_STORAGE_KEY)));
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    localStorage.setItem(ATTACHMENTS_STORAGE_KEY, JSON.stringify(attachments));
  }, [hydrated, attachments]);

  useEffect(() => {
    if (!hydrated) return;
    localStorage.setItem(PROJECT_DETAILS_STORAGE_KEY, JSON.stringify(projectDetails));
  }, [hydrated, projectDetails]);

  useEffect(() => {
    if (!hydrated) return;
    if (customIndexMeta) {
      localStorage.setItem(CUSTOM_INDEX_STORAGE_KEY, JSON.stringify(customIndexMeta));
    } else {
      localStorage.removeItem(CUSTOM_INDEX_STORAGE_KEY);
    }
  }, [hydrated, customIndexMeta]);

  // Restore custom index PDF from IndexedDB when metadata says one was attached,
  // and refresh after PDF edits (thumb revision bumps).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!customIndexMeta) {
        setCustomIndexFile(null);
        return;
      }
      const stored = await getFile(CUSTOM_INDEX_FILE_ID);
      if (cancelled) return;
      if (!stored || !isPdfFile(stored)) {
        setCustomIndexMeta(null);
        setCustomIndexFile(null);
        return;
      }
      setCustomIndexFile(asPdfFile(stored));
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    customIndexMeta?.name,
    customIndexMeta?.size,
    customIndexMeta?.lastModified,
    thumbRevisions[CUSTOM_INDEX_FILE_ID],
  ]);

  function bumpThumbRevision(fileId: string) {
    // Preview-page edits are stored as the staged full PDF; regenerating would wipe them.
    // SubmittalLivePreview loads that file via subscribePdfEditSaved / previewEditTick.
    if (fileId === PREVIEW_EDIT_FILE_ID) return;
    setThumbRevisions((prev) => ({
      ...prev,
      [fileId]: (prev[fileId] ?? 0) + 1,
    }));
  }

  async function uploadCustomIndex(file: File | null) {
    if (!file) return;
    if (!isPdfFile(file)) {
      window.alert("Please select a PDF file for the document index.");
      return;
    }
    const normalized = asPdfFile(file);
    await putFile(CUSTOM_INDEX_FILE_ID, normalized);
    setCustomIndexFile(normalized);
    setCustomIndexMeta({
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
    });
    bumpThumbRevision(CUSTOM_INDEX_FILE_ID);
  }

  async function clearCustomIndex() {
    await deleteFile(CUSTOM_INDEX_FILE_ID);
    setCustomIndexFile(null);
    setCustomIndexMeta(null);
    bumpThumbRevision(CUSTOM_INDEX_FILE_ID);
  }

  useEffect(() => {
    return subscribePdfEditSaved((msg) => {
      if (msg.fileId === PREVIEW_EDIT_FILE_ID) {
        setPreviewEditTick((n) => n + 1);
        return;
      }
      bumpThumbRevision(msg.fileId);
    });
  }, []);

  useEffect(() => {
    const edited = searchParams.get("edited")?.trim();
    if (!edited) return;
    if (edited === PREVIEW_EDIT_FILE_ID) {
      setPreviewEditTick((n) => n + 1);
    } else {
      bumpThumbRevision(edited);
    }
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

  if (checking || !session || !hydrated) {
    return <AuthChecking />;
  }

  async function saveNewAttachment() {
    const name = newAttachmentName.trim();
    if (!name) return;

    const id = crypto.randomUUID();
    const remarks = newAttachmentRemarks.trim();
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
        ...(remarks ? { remarks } : {}),
      };
    } else {
      nextRow = { id, name, status: "na", ...(remarks ? { remarks } : {}) };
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
    setNewAttachmentRemarks("");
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

  async function removeStoredPdfPage(fileId: string, page: number, sectionId?: string) {
    const stored = await getFile(fileId);
    if (!stored || !isPdfFile(stored)) return;
    const next = await removePdfPages(asPdfFile(stored), [page]);
    if (!next) {
      if (fileId === CUSTOM_INDEX_FILE_ID) {
        await clearCustomIndex();
        return;
      }
      if (sectionId) await removeAttachment(sectionId);
      return;
    }
    await putFile(fileId, next);
    if (fileId === CUSTOM_INDEX_FILE_ID) {
      setCustomIndexFile(next);
      setCustomIndexMeta({
        name: next.name,
        size: next.size,
        lastModified: next.lastModified,
      });
    } else if (sectionId) {
      setAttachments((prev) =>
        prev.map((row) =>
          row.id === sectionId
            ? {
                ...row,
                storedFileSize: next.size,
                storedFileLastModified: next.lastModified,
              }
            : row,
        ),
      );
    }
    bumpThumbRevision(fileId);
  }

  function submittalDownloadName(pdfRows: ProjectDetailRow[]) {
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
    return `${safeProject || "submittal"}.pdf`;
  }

  async function buildCurrentSubmittalFile() {
    const pdfRows: ProjectDetailRow[] = projectDetails.map(({ label, value }) => ({
      label,
      value,
    }));
    const downloadName = submittalDownloadName(pdfRows);

    // Cover/index/heading edits live in the staged full preview PDF. Regenerating
    // would drop them — download what the live preview is showing instead.
    if (previewRef.current?.hasStagedEdits()) {
      const staged =
        (await getFile(PREVIEW_EDIT_FILE_ID)) ?? previewRef.current.getCurrentFile();
      if (staged && isPdfFile(staged)) {
        return new File([staged], downloadName, {
          type: "application/pdf",
          lastModified: staged.lastModified || Date.now(),
        });
      }
    }

    let indexForPdf = customIndexFile;
    if (customIndexMeta && !indexForPdf) {
      indexForPdf = await getFile(CUSTOM_INDEX_FILE_ID);
    }
    const bytes = await generateSubmittalPdf({
      projectDetails: pdfRows,
      attachments,
      customIndexFile: indexForPdf,
    });
    const buf = (bytes.buffer as ArrayBuffer).slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    );
    return new File([buf], downloadName, {
      type: "application/pdf",
    });
  }

  async function openInCustom() {
    setIsOpeningCustom(true);
    try {
      await persistCustomSubmittalFromFile(await buildCurrentSubmittalFile());
      router.push("/custom-submittal");
    } catch {
      window.alert("Could not open this submittal in Custom.");
    } finally {
      setIsOpeningCustom(false);
    }
  }

  return (
    <div className="sg-page">
      <AppHeader active="submittals" />
      <div className="sg-shell sg-shell-fluid flex min-h-0 flex-1 flex-col">
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(15rem,min(48vw,28rem))] items-stretch gap-4">
          <div className="flex min-h-0 min-w-0 flex-col gap-2 overflow-x-auto overflow-y-auto">
        <div className="sg-panel flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="sg-title">New submittal</h1>
            <p className="sg-subtitle">
              Fill in project details, add attachments, then generate the PDF.
            </p>
          </div>
        </div>

        <div className="sg-panel">
          <h2 className="sg-section-title">Project details</h2>

          <div className="mt-4">
            {projectDetails.map((row) => (
              <div key={row.id} className="group/row relative">
                <div className="flex flex-col gap-2 border-b border-[var(--sg-hairline)] py-3 sm:flex-row sm:items-center sm:gap-3">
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
                <RowInsertRule
                  label="Add project detail row below"
                  onAdd={() =>
                    setProjectDetails((prev) => {
                      const index = prev.findIndex((r) => r.id === row.id);
                      if (index < 0) return [...prev, newDetailRow()];
                      const copy = prev.slice();
                      copy.splice(index + 1, 0, newDetailRow());
                      return copy;
                    })
                  }
                />
              </div>
            ))}
          </div>
        </div>

        <div className="sg-panel flex flex-wrap items-center gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="sg-section-title">Document index</h2>
            <p className="sg-subtitle">
              Optional. Upload index page. If none is attached, it will be auto-generated.
            </p>
          </div>
          {customIndexFile ? (
            <div className="flex min-w-0 items-center gap-3">
              <PdfThumb file={customIndexFile} width={40} />
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">
                  {customIndexMeta?.name || customIndexFile.name}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void clearCustomIndex()}
                className="sg-icon-action sg-icon-action-danger"
                aria-label="Remove"
                title="Remove"
              >
                <TrashIcon />
              </button>
            </div>
          ) : (
            <label htmlFor={customIndexInputId} className="sg-btn sg-btn-secondary cursor-pointer">
              Upload index PDF
            </label>
          )}
          <input
            id={customIndexInputId}
            type="file"
            className="hidden"
            accept="application/pdf,.pdf"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = "";
              void uploadCustomIndex(file);
            }}
          />
        </div>

        <div className="sg-panel !p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div>
              <h2 className="sg-section-title">Attachments</h2>
              {attachments.length > 1 ? (
                <p className="sg-subtitle">Use the drag handle to reorder</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => openAddAttachment(attachments.length ? attachments[attachments.length - 1]!.id : null)}
              className="sg-btn sg-btn-secondary"
            >
              Add attachment
            </button>
          </div>

          {isAddingAttachment && addingAfterId === null ? (
            <AttachmentAddRow
              name={newAttachmentName}
              setName={setNewAttachmentName}
              remarks={newAttachmentRemarks}
              setRemarks={setNewAttachmentRemarks}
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

          <div>
            {attachments.length === 0 && !(isAddingAttachment && addingAfterId === null) ? (
              <div className="p-4">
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
              </div>
            ) : (
              <AttachmentList
                attachments={attachments}
                thumbRevisions={thumbRevisions}
                addingAfterId={addingAfterId}
                isAddingAttachment={isAddingAttachment}
                onReorder={setAttachments}
                onEdit={editAttachment}
                onRemove={(id) => void removeAttachment(id)}
                onAddBelow={openAddAttachment}
                onSelect={(row) => previewRef.current?.scrollToSection(row.id)}
                addForm={
                  <AttachmentAddRow
                    name={newAttachmentName}
                    setName={setNewAttachmentName}
                    remarks={newAttachmentRemarks}
                    setRemarks={setNewAttachmentRemarks}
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
                }
              />
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
          <button
            type="button"
            disabled={isGenerating || isOpeningCustom}
            onClick={() => void openInCustom()}
            className="sg-btn sg-btn-secondary"
          >
            {isOpeningCustom ? "Opening Custom…" : "Go To Custom"}
          </button>
          <button
            type="button"
            disabled={isGenerating || isOpeningCustom}
            onClick={async () => {
              try {
                setIsGenerating(true);
                const rawFile = await buildCurrentSubmittalFile();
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
            ref={previewRef}
            projectDetails={previewDetails}
            attachments={attachments}
            revisionKey={previewRevisionKey}
            previewEditTick={previewEditTick}
            useCustomIndex={Boolean(customIndexFile)}
            lockPageWidth={isAddingAttachment}
            onRemovePage={(info) => {
              if (info.heading && info.sectionId) {
                setAttachments((prev) =>
                  prev.map((row) =>
                    row.id === info.sectionId ? { ...row, hideHeading: true } : row,
                  ),
                );
                return;
              }
              if (info.fileId && info.page != null) {
                void removeStoredPdfPage(info.fileId, info.page, info.sectionId);
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}

function AttachmentAddRow({
  name,
  setName,
  remarks,
  setRemarks,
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
  remarks: string;
  setRemarks: (v: string) => void;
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
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [companyDocKeys, setCompanyDocKeys] = useState<string[]>([]);
  const [uploadedCount, setUploadedCount] = useState(0);
  const [isLoadingCompanyDoc, setIsLoadingCompanyDoc] = useState(false);
  const companyFilesRef = useRef<File[]>([]);
  const uploadedFilesRef = useRef<File[]>([]);
  const mergeSeqRef = useRef(0);
  const hasFile = !!file;

  async function syncFromSources() {
    const companyFiles = companyFilesRef.current;
    const uploads = uploadedFilesRef.current;
    const all = [...companyFiles, ...uploads];
    const seq = ++mergeSeqRef.current;
    setMergeError(null);

    if (all.length === 0) {
      setFile(null);
      setIsMerging(false);
      return;
    }

    // Single file: set immediately (no merge) so upload always feels instant.
    if (all.length === 1) {
      const only = all[0]!;
      setFile(only);
      setAttached(true);
      if (!name.trim()) setName(only.name.replace(/\.pdf$/i, ""));
      setIsMerging(false);
      return;
    }

    setIsMerging(true);
    try {
      const merged = await mergeSelectedFiles(all);
      if (seq !== mergeSeqRef.current) return;
      if (!merged) {
        setMergeError("Could not merge the selected PDFs.");
        return;
      }
      setFile(merged);
      setAttached(true);
      if (!name.trim()) {
        const first = all[0]!.name.replace(/\.pdf$/i, "");
        setName(`${first} (+${all.length - 1})`);
      }
    } catch (err) {
      if (seq !== mergeSeqRef.current) return;
      setMergeError(
        err instanceof Error ? err.message : "Could not merge the selected PDFs.",
      );
    } finally {
      if (seq === mergeSeqRef.current) setIsMerging(false);
    }
  }

  async function applyCompanyDocuments(ids: string[], files: File[]) {
    setCompanyDocKeys(ids);
    companyFilesRef.current = files;
    setIsLoadingCompanyDoc(true);
    try {
      await syncFromSources();
    } finally {
      setIsLoadingCompanyDoc(false);
    }
  }

  const sourceSummary = (() => {
    const parts: string[] = [];
    if (companyDocKeys.length > 0) {
      parts.push(
        `${companyDocKeys.length} company doc${companyDocKeys.length === 1 ? "" : "s"}`,
      );
    }
    if (uploadedCount > 0) {
      parts.push(
        `${uploadedCount} uploaded file${uploadedCount === 1 ? "" : "s"}`,
      );
    }
    return parts.length > 0 ? parts.join(" + ") : null;
  })();

  return (
    <div className="border-t border-[var(--sg-hairline)] bg-[var(--sg-accent-soft)] p-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
        <div className="sm:col-span-3">
          <CompanyDocumentsPicker
            selectedIds={companyDocKeys}
            disabled={isLoadingCompanyDoc || isMerging}
            hint="Select company docs and/or upload from your computer — all PDFs are merged into one attachment."
            onSelectionChange={(ids, files) => {
              void applyCompanyDocuments(ids, files);
            }}
          />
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

        <div className="sm:col-span-3">
          <label className="sg-label">Remarks</label>
          <input
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            className="sg-input"
            placeholder="Optional — shown on the document index"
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
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                  <label
                    htmlFor={fileInputId}
                    className="sg-btn sg-btn-primary h-10 cursor-pointer"
                  >
                    Select file
                  </label>
                  <input
                    id={fileInputId}
                    type="file"
                    className="hidden"
                    accept="application/pdf,.pdf"
                    multiple
                    onChange={(e) => {
                      // FileList is live — snapshot BEFORE clearing the input.
                      const snapshot =
                        e.target.files && e.target.files.length > 0
                          ? Array.from(e.target.files)
                          : [];
                      e.target.value = "";
                      if (snapshot.length === 0) return;
                      const incoming = snapshot.filter(isPdfFile).map(asPdfFile);
                      if (incoming.length === 0) {
                        setMergeError("Please choose PDF files.");
                        return;
                      }
                      uploadedFilesRef.current = [
                        ...uploadedFilesRef.current,
                        ...incoming,
                      ];
                      setUploadedCount(uploadedFilesRef.current.length);
                      void syncFromSources();
                    }}
                  />
                  <div className="min-w-0 text-xs text-[var(--sg-muted)]">
                    {isLoadingCompanyDoc ? (
                      "Loading company documents…"
                    ) : isMerging ? (
                      "Merging files…"
                    ) : file ? (
                      <span className="truncate">
                        {file.name}
                        {sourceSummary ? ` (${sourceSummary})` : ""}
                      </span>
                    ) : (
                      "No file selected"
                    )}
                  </div>
                </div>
                {mergeError ? (
                  <p className="text-xs text-[var(--sg-danger,#b42318)]">{mergeError}</p>
                ) : null}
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
          disabled={!canSave || isLoadingCompanyDoc || isMerging}
          onClick={onSave}
          className="sg-btn sg-btn-primary h-10"
        >
          Add
        </button>
      </div>
    </div>
  );
}

