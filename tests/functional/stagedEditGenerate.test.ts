import { describe, expect, it } from "vitest";
import {
  CUSTOM_INDEX_FILE_ID,
  PREVIEW_EDIT_FILE_ID,
  clearStagedPreviewEdit,
  hasStagedPreviewEditFlag,
  markStagedPreviewEdit,
} from "@/app/lib/pdf/pdfEditNav";
import { deleteFile, getFile, getFileRetry, putFile } from "@/app/lib/fileStore";
import { asPdfFile, getPdfPageCount } from "@/app/lib/pdf/pdfFiles";
import { makePdfFile, pdfPageCount } from "../helpers/pdfFixtures";

/**
 * Mirrors buildCurrentSubmittalFile staged-edit preference from submittal-go:
 * when the live preview has staged edits (or the desktop session flag is set),
 * Generate must download PREVIEW_EDIT_FILE_ID instead of regenerating.
 */
async function buildCurrentSubmittalFile(opts: {
  hasStagedEdits: boolean;
  getCurrentFile: () => File | null;
  regenerate: () => Promise<File>;
}): Promise<File> {
  if (opts.hasStagedEdits || hasStagedPreviewEditFlag()) {
    const staged =
      (await getFileRetry(PREVIEW_EDIT_FILE_ID)) ?? opts.getCurrentFile();
    if (staged) return asPdfFile(staged);
  }
  return opts.regenerate();
}

describe("staged edit Generate preference", () => {
  it("prefers PREVIEW_EDIT_FILE_ID over regenerating when staged edits exist", async () => {
    const staged = await makePdfFile(4, "edited-preview.pdf");
    const regenerated = await makePdfFile(2, "fresh.pdf");
    await putFile(PREVIEW_EDIT_FILE_ID, staged);

    const result = await buildCurrentSubmittalFile({
      hasStagedEdits: true,
      getCurrentFile: () => null,
      regenerate: async () => regenerated,
    });

    expect(await pdfPageCount(result)).toBe(4);
    expect(result.size).toBe(staged.size);
  });

  it("uses the durable staged flag after remount (hasStagedEdits false)", async () => {
    const staged = await makePdfFile(5, "remount-staged.pdf");
    const regenerated = await makePdfFile(1, "fresh.pdf");
    await putFile(PREVIEW_EDIT_FILE_ID, staged);
    await markStagedPreviewEdit();

    const result = await buildCurrentSubmittalFile({
      hasStagedEdits: false,
      getCurrentFile: () => null,
      regenerate: async () => regenerated,
    });

    expect(hasStagedPreviewEditFlag()).toBe(true);
    expect(await pdfPageCount(result)).toBe(5);
    await clearStagedPreviewEdit();
  });

  it("falls back to the in-memory current file when IndexedDB staged id is missing", async () => {
    await deleteFile(PREVIEW_EDIT_FILE_ID);
    await clearStagedPreviewEdit();
    const current = await makePdfFile(3, "memory.pdf");
    const regenerated = await makePdfFile(1, "fresh.pdf");

    const result = await buildCurrentSubmittalFile({
      hasStagedEdits: true,
      getCurrentFile: () => current,
      regenerate: async () => regenerated,
    });

    expect(await getPdfPageCount(result)).toBe(3);
  });

  it("regenerates when there are no staged edits and no session flag", async () => {
    await clearStagedPreviewEdit();
    const staged = await makePdfFile(9, "stale.pdf");
    await putFile(PREVIEW_EDIT_FILE_ID, staged);
    const regenerated = await makePdfFile(2, "fresh.pdf");

    const result = await buildCurrentSubmittalFile({
      hasStagedEdits: false,
      getCurrentFile: () => staged,
      regenerate: async () => regenerated,
    });

    expect(await pdfPageCount(result)).toBe(2);
  });

  it("stores and reloads a custom index under CUSTOM_INDEX_FILE_ID", async () => {
    const index = await makePdfFile(2, "index.pdf");
    await putFile(CUSTOM_INDEX_FILE_ID, asPdfFile(index));
    const loaded = await getFile(CUSTOM_INDEX_FILE_ID);
    expect(loaded).not.toBeNull();
    expect(await pdfPageCount(loaded!)).toBe(2);
    await deleteFile(CUSTOM_INDEX_FILE_ID);
    expect(await getFile(CUSTOM_INDEX_FILE_ID)).toBeNull();
  });
});
