import { beforeEach, describe, expect, it } from "vitest";
import { generateSubmittalPdfWithTargets } from "@/app/lib/pdf/generateSubmittalPdf";
import type { AttachmentRow } from "@/app/lib/pdf/generateSubmittalPdf";
import { CUSTOM_INDEX_FILE_ID } from "@/app/lib/pdf/pdfEditNav";
import { getFile, putFile } from "@/app/lib/fileStore";
import { getPdfPageCount } from "@/app/lib/pdf/pdfFiles";
import { mockAssetFetch } from "../helpers/assetFetch";
import { makePdfFile, pdfPageCount } from "../helpers/pdfFixtures";

/**
 * Generate and the live preview share one page map produced by the generator.
 * Overlay roles must line up with real pages even when pages overflow.
 */
describe("generator page map (overlay roles)", () => {
  beforeEach(() => {
    mockAssetFetch();
  });

  async function pdfFromBytes(bytes: Uint8Array) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return new File([buf], "out.pdf", { type: "application/pdf" });
  }

  it("returns one unique role per output page", async () => {
    await putFile("a2", await makePdfFile(2, "two.pdf"));
    const attachments: AttachmentRow[] = [
      { id: "a1", name: "N/A item", status: "na" },
      { id: "a2", name: "Two pages", status: "attached" },
      { id: "a3", name: "No heading", status: "na", hideHeading: true },
    ];
    const { bytes, targets } = await generateSubmittalPdfWithTargets({
      projectDetails: [{ label: "Project", value: "X" }],
      attachments,
    });
    expect(await pdfPageCount(await pdfFromBytes(bytes))).toBe(targets.length);
    expect(targets.map((t) => t.role)).toEqual([
      "cover",
      "auto-index",
      "heading:a1",
      "na:a1",
      "heading:a2",
      "att:a2:p1",
      "att:a2:p2",
      "na:a3",
    ]);
  });

  it("keeps headings aligned when the generated index overflows onto a second page", async () => {
    const attachments: AttachmentRow[] = Array.from({ length: 60 }, (_, i) => ({
      id: `a${i}`,
      name: `Attachment number ${i} with a reasonably long description`,
      status: "na" as const,
      hideHeading: true,
    }));
    const { bytes, targets } = await generateSubmittalPdfWithTargets({
      projectDetails: [{ label: "Project", value: "Big" }],
      attachments,
    });
    const roles = targets.map((t) => t.role);
    expect(await pdfPageCount(await pdfFromBytes(bytes))).toBe(targets.length);
    expect(roles).toContain("auto-index:2");
    expect(new Set(roles).size).toBe(roles.length);
    // The first N/A page comes right after the last index page.
    const lastIndex = roles.map((r) => r?.startsWith("auto-index")).lastIndexOf(true);
    expect(roles[lastIndex + 1]).toBe("na:a0");
    expect(roles[roles.length - 1]).toBe("na:a59");
  });

  it("maps custom index pages to the stored index file", async () => {
    const index = await makePdfFile(2, "index.pdf");
    await putFile(CUSTOM_INDEX_FILE_ID, index);
    const stored = await getFile(CUSTOM_INDEX_FILE_ID);
    expect(stored).not.toBeNull();
    expect(await getPdfPageCount(stored!)).toBe(2);

    const { targets } = await generateSubmittalPdfWithTargets({
      projectDetails: [],
      attachments: [],
      customIndexFile: stored,
    });
    expect(targets.map((t) => t.role)).toEqual([
      "cover",
      `att:${CUSTOM_INDEX_FILE_ID}:p1`,
      `att:${CUSTOM_INDEX_FILE_ID}:p2`,
    ]);
    expect(targets[1]?.attachment?.fileId).toBe(CUSTOM_INDEX_FILE_ID);
  });
});
