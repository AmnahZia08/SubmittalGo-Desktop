"use client";

import dynamic from "next/dynamic";

export { ensurePdfWorker } from "../lib/pdf/pdfWorker";

export const ReactPdfDocument = dynamic(
  async () => {
    const mod = await import("react-pdf");
    return mod.Document;
  },
  { ssr: false },
);

export const ReactPdfPage = dynamic(
  async () => {
    const mod = await import("react-pdf");
    return mod.Page;
  },
  { ssr: false },
);
