import { describe, expect, it } from "vitest";
import { getPdfBytes } from "@/app/lib/pdf/pdfBytes";
import { makePdfFile } from "../helpers/pdfFixtures";

describe("getPdfBytes", () => {
  it("returns a copy of the blob bytes", async () => {
    const file = await makePdfFile(1);
    const bytes = await getPdfBytes(file);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBe(file.size);
    expect(bytes[0]).toBe(0x25); // '%' of %PDF
  });

  it("caches per Blob so repeated reads share one promise", async () => {
    const file = await makePdfFile(1);
    const a = getPdfBytes(file);
    const b = getPdfBytes(file);
    expect(a).toBe(b);
    expect((await a).byteLength).toBe((await b).byteLength);
  });

  it("does not share cache across different Blob instances", async () => {
    const a = await makePdfFile(1);
    const b = await makePdfFile(1);
    expect(getPdfBytes(a)).not.toBe(getPdfBytes(b));
  });
});
