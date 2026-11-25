import { describe, expect, it } from "vitest";
import {
  asPdfFile,
  getPdfPageCount,
  mergeSelectedFiles,
  removePdfPages,
} from "@/app/lib/pdf/pdfFiles";
import { makePdfFile, pdfPageCount } from "../helpers/pdfFixtures";

describe("asPdfFile", () => {
  it("returns the same file when MIME is already application/pdf", async () => {
    const file = await makePdfFile(1, "ok.pdf");
    expect(asPdfFile(file)).toBe(file);
  });

  it("rewrites empty MIME so IndexedDB-restored files still merge", async () => {
    const file = await makePdfFile(1, "restored.pdf", { emptyType: true });
    expect(file.type).toBe("");
    const normalized = asPdfFile(file);
    expect(normalized.type).toBe("application/pdf");
    expect(normalized.name).toBe("restored.pdf");
    expect(normalized).not.toBe(file);
  });

  it("defaults name when missing", () => {
    const file = new File([new Uint8Array([1])], "", { type: "application/octet-stream" });
    expect(asPdfFile(file).name).toBe("document.pdf");
  });
});

describe("getPdfPageCount", () => {
  it("returns the page count for a multi-page PDF", async () => {
    const file = await makePdfFile(3);
    expect(await getPdfPageCount(file)).toBe(3);
  });

  it("caches per Blob instance", async () => {
    const file = await makePdfFile(2);
    const first = await getPdfPageCount(file);
    const second = await getPdfPageCount(file);
    expect(first).toBe(2);
    expect(second).toBe(2);
  });
});

describe("removePdfPages", () => {
  it("returns null when every page is removed", async () => {
    const file = await makePdfFile(2);
    expect(await removePdfPages(file, [1, 2])).toBeNull();
  });

  it("returns the original (normalized) file when nothing valid is removed", async () => {
    const file = await makePdfFile(2, "keep.pdf");
    const result = await removePdfPages(file, [0, -1, 99]);
    expect(result).not.toBeNull();
    expect(await pdfPageCount(result!)).toBe(2);
    expect(result!.type).toBe("application/pdf");
  });

  it("drops only the requested 1-based pages", async () => {
    const file = await makePdfFile(4, "multi.pdf");
    const result = await removePdfPages(file, [2, 4]);
    expect(result).not.toBeNull();
    expect(await pdfPageCount(result!)).toBe(2);
    expect(result!.name).toBe("multi.pdf");
  });

  it("ignores duplicate remove indices", async () => {
    const file = await makePdfFile(3);
    const result = await removePdfPages(file, [2, 2, 2]);
    expect(await pdfPageCount(result!)).toBe(2);
  });
});

describe("mergeSelectedFiles", () => {
  it("returns null when there are no PDFs", async () => {
    const txt = new File(["hi"], "notes.txt", { type: "text/plain" });
    expect(await mergeSelectedFiles([txt])).toBeNull();
    expect(await mergeSelectedFiles([])).toBeNull();
  });

  it("returns the single PDF unchanged (by reference after asPdfFile)", async () => {
    const file = await makePdfFile(1, "solo.pdf");
    const result = await mergeSelectedFiles([file]);
    expect(result).toBe(file);
  });

  it("merges multiple PDFs and names the result from the first file", async () => {
    const a = await makePdfFile(1, "Alpha.pdf");
    const b = await makePdfFile(2, "Beta.pdf");
    const merged = await mergeSelectedFiles([a, b]);
    expect(merged).not.toBeNull();
    expect(merged!.name).toBe("Alpha-merged-2.pdf");
    expect(merged!.type).toBe("application/pdf");
    expect(await pdfPageCount(merged!)).toBe(3);
  });

  it("includes extension-only PDFs with empty MIME and skips non-PDFs", async () => {
    const pdf = await makePdfFile(1, "empty-type.pdf", { emptyType: true });
    const junk = new File(["x"], "photo.png", { type: "image/png" });
    const other = await makePdfFile(1, "second.pdf");
    const merged = await mergeSelectedFiles([junk, pdf, other]);
    expect(await pdfPageCount(merged!)).toBe(2);
  });
});
