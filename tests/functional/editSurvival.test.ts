import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearPreviewOverlayLayer,
  loadPreviewOverlayLayer,
  overlaysToRoleItems,
  remapRoleOverlaysToPages,
  replacePreviewOverlayItemsForRoles,
  resetPreviewOverlayMigrationForTests,
  rolesForTargets,
} from "@/app/lib/pdf/previewOverlayLayer";
import { buildSubmittalWithEdits } from "@/app/lib/pdf/submittalWithEdits";
import type { AttachmentRow } from "@/app/lib/pdf/generateSubmittalPdf";
import type { TextOverlay } from "@/app/lib/pdf/textOverlays";
import { putFile } from "@/app/lib/fileStore";
import { resetOverlayImageCacheForTests } from "@/app/lib/imageAssets";
import { installDesktopMock } from "../helpers/desktopMock";
import { mockAssetFetch } from "../helpers/assetFetch";
import { makePdfFile, pdfPageCount, TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

function overlay(partial: Partial<TextOverlay> & { id: string; page: number }): TextOverlay {
  return {
    text: "Approved",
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

const details = [{ label: "Project", value: "ACME Tower" }];

/** What the editor does on Save in preview mode. */
async function editorSave(
  targets: Awaited<ReturnType<typeof buildSubmittalWithEdits>>["targets"],
  overlays: TextOverlay[],
) {
  await replacePreviewOverlayItemsForRoles(
    rolesForTargets(targets),
    overlaysToRoleItems(overlays, targets),
  );
}

describe("edits survive save, form changes, restart and Generate (desktop)", () => {
  let mock: ReturnType<typeof installDesktopMock>;

  beforeEach(async () => {
    mockAssetFetch();
    mock = installDesktopMock();
    resetOverlayImageCacheForTests();
    resetPreviewOverlayMigrationForTests();
    await clearPreviewOverlayLayer();
  });

  afterEach(() => {
    mock.uninstall();
  });

  it("shows a cover stamp right after save and after the form changes", async () => {
    const first = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [],
      useCustomIndex: false,
    });
    expect(first.hasLayerEdits).toBe(false);

    await editorSave(first.targets, [
      overlay({
        id: "stamp",
        page: 1,
        kind: "stamp",
        text: "",
        assetId: "lib-1",
        imageBase64: TINY_PNG_BASE64,
        imageMime: "image/png",
      }),
    ]);

    const afterSave = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [],
      useCustomIndex: false,
    });
    expect(afterSave.hasLayerEdits).toBe(true);

    const afterFormChange = await buildSubmittalWithEdits({
      projectDetails: [{ label: "Project", value: "ACME Tower – Phase 2" }],
      attachments: [],
      useCustomIndex: false,
    });
    expect(afterFormChange.hasLayerEdits).toBe(true);
    expect(afterFormChange.file.size).toBeGreaterThan(afterFormChange.clean.size);
  });

  it("keeps a heading note on its attachment when another attachment is inserted before it", async () => {
    const a1: AttachmentRow = { id: "a1", name: "Specs", status: "na" };
    const before = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [a1],
      useCustomIndex: false,
    });
    const headingPage = before.targets.findIndex((t) => t.role === "heading:a1") + 1;
    expect(headingPage).toBeGreaterThan(0);
    await editorSave(before.targets, [overlay({ id: "note", page: headingPage })]);

    const a0: AttachmentRow = { id: "a0", name: "New first", status: "na" };
    const after = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [a0, a1],
      useCustomIndex: false,
    });
    const remapped = remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, after.targets);
    const newHeadingPage = after.targets.findIndex((t) => t.role === "heading:a1") + 1;
    expect(remapped).toEqual([expect.objectContaining({ id: "note", page: newHeadingPage })]);
    expect(newHeadingPage).toBeGreaterThan(headingPage);
  });

  it("includes an edited attachment in Generate even when generated pages also have edits", async () => {
    const original = await makePdfFile(1, "specs.pdf");
    await putFile("a1", original);
    const a1: AttachmentRow = { id: "a1", name: "Specs", status: "attached" };

    const first = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [a1],
      useCustomIndex: false,
    });
    await editorSave(first.targets, [overlay({ id: "cover-note", page: 1 })]);

    // User edits the attachment (burned into the attachment file).
    const editedAttachment = await makePdfFile(3, "specs.pdf", { label: "Edited" });
    await putFile("a1", editedAttachment);

    const generated = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [a1],
      useCustomIndex: false,
    });
    expect(await pdfPageCount(generated.file)).toBe(
      (await pdfPageCount(first.file)) + 2,
    );
    expect(generated.hasLayerEdits).toBe(true);
  });

  it("restores everything after a restart (fresh renderer, same userData)", async () => {
    const first = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [],
      useCustomIndex: false,
    });
    await editorSave(first.targets, [
      overlay({
        id: "sig",
        page: 1,
        kind: "signature",
        text: "",
        assetId: "lib-sig",
        imageBase64: TINY_PNG_BASE64,
        imageMime: "image/png",
      }),
    ]);

    // Restart: new renderer state, localStorage on a new origin, same disk/state.
    mock.uninstall();
    localStorage.clear();
    sessionStorage.clear();
    resetOverlayImageCacheForTests();
    mock = installDesktopMock({ disk: mock.disk, state: mock.state });

    const relaunched = await buildSubmittalWithEdits({
      projectDetails: details,
      attachments: [],
      useCustomIndex: false,
    });
    expect(relaunched.hasLayerEdits).toBe(true);
    expect(relaunched.file.size).toBeGreaterThan(relaunched.clean.size);
  });
});
