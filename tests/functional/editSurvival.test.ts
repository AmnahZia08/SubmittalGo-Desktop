import { beforeEach, describe, expect, it } from "vitest";
import {
  applyStoredOverlayLayerToPdf,
  clearPreviewOverlayLayer,
  loadPreviewOverlayLayer,
  mergePreviewOverlayLayer,
  overlaysToRoleItems,
  type PreviewPageTargetSnapshot,
} from "@/app/lib/pdf/previewOverlayLayer";
import {
  clearStagedPreviewEdit,
  hasStagedPreviewEditFlag,
  markStagedPreviewEdit,
  PREVIEW_EDIT_FILE_ID,
} from "@/app/lib/pdf/pdfEditNav";
import { asPdfFile } from "@/app/lib/pdf/pdfFiles";
import type { TextOverlay } from "@/app/lib/pdf/textOverlays";
import { deleteFile, getFileRetry, putFile } from "@/app/lib/fileStore";
import { makePdfFile, pdfPageCount } from "../helpers/pdfFixtures";

function textOverlay(
  partial: Partial<TextOverlay> & { id: string; page: number; text?: string },
): TextOverlay {
  return {
    text: "Edited cover",
    x: 0.1,
    y: 0.2,
    boxW: 0.4,
    boxH: 0.06,
    fontSize: 14,
    color: "#102033",
    backgroundColor: "#ffffff",
    ...partial,
  };
}

/**
 * Mirrors SubmittalLivePreview after a form change:
 * regenerate a fresh PDF, re-apply the overlay layer, stage for Generate.
 */
async function regenerateAndRestage(
  freshPdf: File,
  targets: PreviewPageTargetSnapshot[],
) {
  const applied = await applyStoredOverlayLayerToPdf(freshPdf, targets);
  if (applied.hasLayerEdits) {
    await putFile(PREVIEW_EDIT_FILE_ID, asPdfFile(applied.file));
    await markStagedPreviewEdit();
  } else {
    await clearStagedPreviewEdit();
  }
  return applied;
}

describe("edit survival after form / structure changes", () => {
  beforeEach(async () => {
    await clearPreviewOverlayLayer();
    await clearStagedPreviewEdit();
    await deleteFile(PREVIEW_EDIT_FILE_ID);
  });

  it("re-applies cover text onto a freshly regenerated PDF", async () => {
    const beforeTargets: PreviewPageTargetSnapshot[] = [{}, {}];
    await mergePreviewOverlayLayer(
      overlaysToRoleItems(
        [textOverlay({ id: "cover-1", page: 1, text: "ACME Tower" })],
        beforeTargets,
      ),
    );

    const fresh = await makePdfFile(2, "regenerated.pdf", { label: "Original cover" });
    const afterTargets: PreviewPageTargetSnapshot[] = [{}, {}];
    const result = await regenerateAndRestage(fresh, afterTargets);

    expect(result.hasLayerEdits).toBe(true);
    expect(await pdfPageCount(result.file)).toBe(2);
    // Burned PDF should differ from the clean regenerate.
    expect(result.file.size).not.toBe(fresh.size);
    expect(hasStagedPreviewEditFlag()).toBe(true);
    const staged = await getFileRetry(PREVIEW_EDIT_FILE_ID);
    expect(staged).not.toBeNull();
    expect(staged!.size).toBe(result.file.size);
  });

  it("keeps cover + heading overlays when a new attachment is inserted", async () => {
    const before: PreviewPageTargetSnapshot[] = [
      {},
      {},
      { heading: true, sectionId: "a1" },
      { attachment: { fileId: "a1", name: "Specs", page: 1 }, sectionId: "a1" },
    ];
    await mergePreviewOverlayLayer(
      overlaysToRoleItems(
        [
          textOverlay({ id: "cover-1", page: 1, text: "Cover stamp text" }),
          textOverlay({ id: "head-1", page: 3, text: "Heading note" }),
        ],
        before,
      ),
    );
    expect(loadPreviewOverlayLayer().items).toHaveLength(2);

    // New attachment a2 inserted before a1 — heading:a1 moves later.
    const after: PreviewPageTargetSnapshot[] = [
      {},
      {},
      { heading: true, sectionId: "a2" },
      { attachment: { fileId: "a2", name: "New", page: 1 }, sectionId: "a2" },
      { heading: true, sectionId: "a1" },
      { attachment: { fileId: "a1", name: "Specs", page: 1 }, sectionId: "a1" },
    ];
    const fresh = await makePdfFile(6, "with-new-attachment.pdf");
    const result = await applyStoredOverlayLayerToPdf(fresh, after);

    expect(result.hasLayerEdits).toBe(true);
    expect(await pdfPageCount(result.file)).toBe(6);
    expect(result.file.size).toBeGreaterThan(fresh.size);
  });

  it("does not stage edits when the overlay layer is empty", async () => {
    const fresh = await makePdfFile(1, "clean.pdf");
    const result = await regenerateAndRestage(fresh, [{}]);
    expect(result.hasLayerEdits).toBe(false);
    expect(result.file.size).toBe(fresh.size);
    expect(hasStagedPreviewEditFlag()).toBe(false);
    expect(await getFileRetry(PREVIEW_EDIT_FILE_ID, 2, 10)).toBeNull();
  });

  it("drops overlays for removed attachments but keeps cover", async () => {
    await mergePreviewOverlayLayer([
      {
        role: "cover",
        overlay: textOverlay({ id: "cover-1", page: 1, text: "Keep me" }),
      },
      {
        role: "heading:removed",
        overlay: textOverlay({ id: "gone", page: 3, text: "Drop me" }),
      },
    ]);

    const after: PreviewPageTargetSnapshot[] = [{}, {}];
    const fresh = await makePdfFile(2, "after-remove.pdf");
    const result = await applyStoredOverlayLayerToPdf(fresh, after);
    expect(result.hasLayerEdits).toBe(true);
    // Only cover remaps — still an edit.
    expect(result.file.size).not.toBe(fresh.size);
  });

  it("keeps overlay layer and staged flag after simulated app quit (sessionStorage cleared)", async () => {
    const targets: PreviewPageTargetSnapshot[] = [{}, {}];
    await mergePreviewOverlayLayer(
      overlaysToRoleItems(
        [textOverlay({ id: "cover-1", page: 1, text: "Survive quit" })],
        targets,
      ),
    );
    const fresh = await makePdfFile(2, "before-quit.pdf");
    await regenerateAndRestage(fresh, targets);

    // Simulate Electron window close: sessionStorage is wiped, localStorage is not.
    sessionStorage.clear();

    expect(hasStagedPreviewEditFlag()).toBe(true);
    expect(loadPreviewOverlayLayer().items).toHaveLength(1);
    expect(loadPreviewOverlayLayer().items[0]?.overlay.text).toBe("Survive quit");

    const staged = await getFileRetry(PREVIEW_EDIT_FILE_ID);
    expect(staged).not.toBeNull();

    // Cold start without staged file would still re-apply from durable layer.
    await deleteFile(PREVIEW_EDIT_FILE_ID);
    await clearStagedPreviewEdit();
    const relaunch = await makePdfFile(2, "after-relaunch.pdf", {
      label: "Clean regenerate",
    });
    const reapplied = await applyStoredOverlayLayerToPdf(relaunch, targets);
    expect(reapplied.hasLayerEdits).toBe(true);
    expect(reapplied.file.size).not.toBe(relaunch.size);
  });
});
