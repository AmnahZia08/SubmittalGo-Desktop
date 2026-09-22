"use client";

import { useEffect, useState } from "react";
import { getFile } from "../lib/fileStore";
import { PdfThumb } from "./PdfThumb";

/**
 * Loads an attachment File from IndexedDB and renders a live first-page thumbnail.
 * Shows a compact placeholder for N/A or missing files.
 */
export function AttachmentThumb({
  attachmentId,
  status,
  width = 56,
  revision = 0,
}: {
  attachmentId: string;
  status: "attached" | "na";
  width?: number;
  /** Bump after editing so the preview reloads from IndexedDB. */
  revision?: number;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [missing, setMissing] = useState(false);
  const height = Math.round(width * (180 / 130));

  useEffect(() => {
    if (status !== "attached") {
      setFile(null);
      setMissing(false);
      return;
    }

    let cancelled = false;
    setFile(null);
    setMissing(false);
    void (async () => {
      const stored = await getFile(attachmentId);
      if (cancelled) return;
      if (!stored) {
        setFile(null);
        setMissing(true);
        return;
      }
      setFile(stored);
    })();

    return () => {
      cancelled = true;
    };
  }, [attachmentId, status, revision]);

  if (status === "na") {
    return (
      <div
        className="flex shrink-0 items-center justify-center rounded-[0.75rem] border border-dashed border-[var(--sg-line)] bg-white/50 text-[10px] font-semibold uppercase tracking-wide text-[var(--sg-muted)]"
        style={{ width, height }}
      >
        N/A
      </div>
    );
  }

  if (missing) {
    return (
      <div
        className="flex shrink-0 items-center justify-center rounded-[0.75rem] border border-[var(--sg-line)] bg-[var(--sg-warn-soft)] p-1 text-center text-[10px] text-[var(--sg-warn)]"
        style={{ width, height }}
      >
        Missing
      </div>
    );
  }

  if (!file) {
    return (
      <div
        className="shrink-0 animate-pulse rounded-[0.75rem] bg-[var(--sg-accent-soft)]"
        style={{ width, height }}
      />
    );
  }

  return <PdfThumb file={file} width={width} />;
}
