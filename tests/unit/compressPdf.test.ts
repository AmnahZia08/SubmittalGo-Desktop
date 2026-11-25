import { describe, expect, it } from "vitest";
import { MAX_PDF_BYTES, compressPdfUnderMaxBytes } from "@/app/lib/pdf/compressPdf";
import { makePdfFile } from "../helpers/pdfFixtures";

describe("compressPdfUnderMaxBytes", () => {
  it("exposes the 10 MB hard cap", () => {
    expect(MAX_PDF_BYTES).toBe(10 * 1024 * 1024);
  });

  it("returns the original file when already under the limit", async () => {
    const file = await makePdfFile(1, "small.pdf");
    const result = await compressPdfUnderMaxBytes(file);
    expect(result.file).toBe(file);
    expect(result.compressed).toBe(false);
    expect(result.stillOverLimit).toBe(false);
  });

  it("respects a custom maxBytes without rasterizing when under it", async () => {
    const file = await makePdfFile(1);
    const result = await compressPdfUnderMaxBytes(file, file.size + 1);
    expect(result.compressed).toBe(false);
    expect(result.file).toBe(file);
  });
});
