"use client";

import { useEffect, useState } from "react";
import { useBodyScrollLock } from "../lib/useBodyScrollLock";
import { CloseIcon } from "./ActionIcons";
import { PdfThumb } from "./PdfThumb";

type Props = {
  file: File;
  pageNumber: number;
  onClose: () => void;
};

/** Full-screen enlarged single-page PDF preview. */
export function PagePreviewModal({ file, pageNumber, onClose }: Props) {
  const [pageWidth, setPageWidth] = useState(480);
  useBodyScrollLock(true);

  useEffect(() => {
    const update = () => {
      const maxW = Math.max(160, window.innerWidth - 48);
      const maxH = Math.max(160, window.innerHeight - 48);
      setPageWidth(Math.floor(Math.min(maxW, maxH * (210 / 297))));
    };
    update();
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-[color-mix(in_srgb,var(--sg-ink)_35%,transparent)] p-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Page ${pageNumber}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        type="button"
        onClick={onClose}
        className="sg-icon-action absolute right-4 top-4 z-10 rounded-full !bg-white !text-[var(--sg-ink)] shadow-sm"
        aria-label="Close"
        title="Close"
      >
        <CloseIcon />
      </button>
      <PdfThumb
        file={file}
        pageNumber={pageNumber}
        width={pageWidth}
        fit="page"
        className="overflow-hidden rounded-sm bg-white shadow-lg"
      />
    </div>
  );
}
