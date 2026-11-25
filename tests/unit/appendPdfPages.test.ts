import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  PdfPageAppender,
  appendPdfPages,
  loadPdfLibDocument,
  mergePdfFiles,
} from "@/app/lib/pdf/appendPdfPages";
import { makePdfFile, pdfPageCount } from "../helpers/pdfFixtures";

describe("loadPdfLibDocument", () => {
  it("caches parsed documents per byte buffer", async () => {
    const file = await makePdfFile(2);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const first = await loadPdfLibDocument(bytes);
    const second = await loadPdfLibDocument(bytes);
    // Same PDFDocument instance (WeakMap), even though async wrappers differ.
    expect(first).toBe(second);
    expect(first.getPageCount()).toBe(2);
  });
});

describe("appendPdfPages / mergePdfFiles", () => {
  it("appends all pages from a source into an output document", async () => {
    const src = await makePdfFile(3);
    const out = await PDFDocument.create();
    await appendPdfPages(out, new Uint8Array(await src.arrayBuffer()));
    expect(out.getPageCount()).toBe(3);
  });

  it("appends only selected 1-based pages and skips invalid indices", async () => {
    const src = await makePdfFile(4);
    const out = await PDFDocument.create();
    await appendPdfPages(out, new Uint8Array(await src.arrayBuffer()), [1, 3, 0, 99]);
    expect(out.getPageCount()).toBe(2);
  });

  it("no-ops when no valid pages are requested", async () => {
    const src = await makePdfFile(2);
    const out = await PDFDocument.create();
    await appendPdfPages(out, new Uint8Array(await src.arrayBuffer()), [0, -1]);
    expect(out.getPageCount()).toBe(0);
  });

  it("merges multiple Files into one byte buffer", async () => {
    const a = await makePdfFile(1);
    const b = await makePdfFile(2);
    const bytes = await mergePdfFiles([a, b]);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(3);
  });

  it("PdfPageAppender can append from multiple sources then destroy cleanly", async () => {
    const a = await makePdfFile(1, "a.pdf");
    const b = await makePdfFile(1, "b.pdf");
    const out = await PDFDocument.create();
    const appender = new PdfPageAppender();
    try {
      await appender.appendPages(out, new Uint8Array(await a.arrayBuffer()));
      await appender.appendPages(out, new Uint8Array(await b.arrayBuffer()), [1]);
      expect(out.getPageCount()).toBe(2);
    } finally {
      await appender.destroy();
      await appender.destroy(); // second call is safe
    }
  });
});

describe("merge result as File round-trip", () => {
  it("produces a valid PDF File from merged bytes", async () => {
    const files = [await makePdfFile(1), await makePdfFile(1)];
    const bytes = await mergePdfFiles(files);
    const file = new File([bytes], "merged.pdf", { type: "application/pdf" });
    expect(await pdfPageCount(file)).toBe(2);
  });
});
