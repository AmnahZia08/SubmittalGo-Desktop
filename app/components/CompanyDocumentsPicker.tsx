"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { TrashIcon } from "./ActionIcons";
import {
  addCompanyDocuments,
  listCompanyDocuments,
  loadCompanyDocuments,
  removeCompanyDocument,
  type CompanyDocument,
} from "../lib/companyDocuments";

type Props = {
  selectedIds: string[];
  /** Called when the checked set changes; `files` matches selection order. */
  onSelectionChange: (ids: string[], files: File[]) => void;
  disabled?: boolean;
  /** Extra hint under the title. */
  hint?: string;
};

export function CompanyDocumentsPicker({
  selectedIds,
  onSelectionChange,
  disabled = false,
  hint = "Add PDFs once — they stay on this device. Larger files are compressed automatically. Select one or more to use.",
}: Props) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [docs, setDocs] = useState<CompanyDocument[]>([]);
  const [query, setQuery] = useState("");
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (opts?: { quiet?: boolean }) => {
    if (!opts?.quiet) setIsLoadingList(true);
    setError(null);
    try {
      setDocs(await listCompanyDocuments());
    } catch {
      setDocs([]);
      setError("Could not load company documents.");
    } finally {
      if (!opts?.quiet) setIsLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function applySelection(ids: string[]) {
    if (ids.length === 0) {
      onSelectionChange([], []);
      return;
    }
    setBusyMessage("Loading selected documents…");
    setError(null);
    try {
      const files = await loadCompanyDocuments(ids);
      onSelectionChange(ids, files);
    } catch {
      setError("Could not load the selected documents.");
      onSelectionChange([], []);
    } finally {
      setBusyMessage(null);
    }
  }

  async function handleAdd(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    if (fileInputRef.current) fileInputRef.current.value = "";

    setBusyMessage("Uploading PDFs. Large files are being compressed — please wait.");
    setError(null);
    // Let React paint the status before compression starts.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    try {
      const { skippedMessage } = await addCompanyDocuments(files);
      await refresh({ quiet: true });
      if (skippedMessage) setError(skippedMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add documents.");
    } finally {
      setBusyMessage(null);
    }
  }

  async function handleRemove(id: string) {
    setBusyMessage("Updating library…");
    setError(null);
    try {
      await removeCompanyDocument(id);
      const nextIds = selectedIds.filter((x) => x !== id);
      await refresh({ quiet: true });
      await applySelection(nextIds);
    } catch {
      setError("Could not remove document.");
    } finally {
      setBusyMessage(null);
    }
  }

  const busy = disabled || busyMessage !== null;
  const q = query.trim().toLowerCase();
  const visibleDocs = q
    ? docs.filter(
        (doc) =>
          doc.label.toLowerCase().includes(q) || doc.fileName.toLowerCase().includes(q),
      )
    : docs;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="sg-label" id={`${inputId}-label`}>
            Company documents
          </div>
          <p className="mt-1 text-xs text-[var(--sg-muted)]">{hint}</p>
        </div>
        <div>
          <label
            htmlFor={inputId}
            className={`sg-btn sg-btn-secondary h-9 cursor-pointer px-3 text-sm ${
              busy ? "pointer-events-none opacity-50" : ""
            }`}
          >
            Add PDFs
          </label>
          <input
            id={inputId}
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="hidden"
            disabled={busy}
            onChange={(e) => void handleAdd(e.target.files)}
          />
        </div>
      </div>

      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search documents"
        aria-label="Search company documents"
        disabled={busy}
        className="sg-input mt-2 h-9"
      />

      <div
        role="group"
        aria-labelledby={`${inputId}-label`}
        className="mt-2 max-h-48 min-h-[5.5rem] w-full overflow-y-auto rounded-[0.9rem] border border-[var(--sg-line)] bg-white/70 px-1.5 py-1"
      >
        {isLoadingList ? (
          <div className="px-1 py-1 text-xs text-[var(--sg-muted)]">Loading documents…</div>
        ) : docs.length === 0 ? (
          <div className="flex flex-col items-start gap-1 px-1 py-1.5">
            <p className="text-xs text-[var(--sg-muted)]">No company documents yet.</p>
            <p className="text-xs text-[var(--sg-muted)]">
              Use <span className="font-semibold text-[var(--sg-ink)]">Add PDFs</span> to import
              one or more PDF files. Larger files are compressed automatically.
            </p>
          </div>
        ) : visibleDocs.length === 0 ? (
          <p className="px-1 py-1.5 text-xs text-[var(--sg-muted)]">No documents match.</p>
        ) : (
          visibleDocs.map((doc) => {
            const checked = selectedIds.includes(doc.id);
            return (
              <div
                key={doc.id}
                className="group/doc flex h-7 items-center gap-0.5 rounded px-1 text-xs hover:bg-black/[0.03]"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 shrink-0 accent-[var(--sg-accent)]"
                    checked={checked}
                    disabled={busy}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...selectedIds, doc.id]
                        : selectedIds.filter((k) => k !== doc.id);
                      void applySelection(next);
                    }}
                  />
                  <span className="min-w-0 truncate leading-none" title={doc.fileName}>
                    {doc.label}
                  </span>
                </label>
                <button
                  type="button"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--sg-muted)] opacity-0 transition-colors group-hover/doc:opacity-100 hover:bg-transparent hover:text-red-600 disabled:opacity-0"
                  aria-label={`Remove ${doc.label}`}
                  title="Remove from library"
                  disabled={busy}
                  onClick={() => void handleRemove(doc.id)}
                >
                  <TrashIcon />
                </button>
              </div>
            );
          })
        )}
      </div>

      {error ? <p className="mt-2 text-xs text-[var(--sg-danger,#b42318)]">{error}</p> : null}
      {busyMessage ? <p className="mt-2 text-xs text-[var(--sg-muted)]">{busyMessage}</p> : null}
    </div>
  );
}
