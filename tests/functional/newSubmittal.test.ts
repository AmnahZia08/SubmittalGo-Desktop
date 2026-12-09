import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearSubmittalWorkspace, cleanupUnusedStoredFiles } from "@/app/lib/submittalWorkspace";
import { mergePreviewOverlayLayer, loadPreviewOverlayLayer, resetPreviewOverlayMigrationForTests } from "@/app/lib/pdf/previewOverlayLayer";
import { putFile, resetFileStoreForTests } from "@/app/lib/fileStore";
import { writeDiskRecord } from "@/app/lib/desktop/diskRecordStore";
import { readState, writeState } from "@/app/lib/durableState";
import { resetOverlayImageCacheForTests } from "@/app/lib/imageAssets";
import { installDesktopMock } from "../helpers/desktopMock";
import { makePdfFile, TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

const A1 = "11111111-1111-4111-8111-111111111111";

describe("New submittal + cleanup (desktop)", () => {
  let mock: ReturnType<typeof installDesktopMock>;

  beforeEach(() => {
    mock = installDesktopMock();
    resetFileStoreForTests();
    resetOverlayImageCacheForTests();
    resetPreviewOverlayMigrationForTests();
  });
  afterEach(() => mock.uninstall());

  it("clears form, attachments, index and page edits but keeps the library and company docs", async () => {
    await putFile(A1, await makePdfFile(1, "a.pdf"));
    await putFile("sm-custom-index", await makePdfFile(1, "index.pdf"));
    await putFile("sm-live-preview-edit", await makePdfFile(1, "preview.pdf"));
    await writeState("sm_attachments_v1", JSON.stringify([{ id: A1, name: "A", status: "attached" }]));
    await writeState("sm_custom_index_v1", JSON.stringify({ name: "index.pdf", size: 1, lastModified: 0 }));
    await writeDiskRecord({ prefix: "ia", id: "lib", dataBase64: TINY_PNG_BASE64, name: "s", type: "image/png", record: {} });
    await writeDiskRecord({ prefix: "cd", id: "doc", data: new Uint8Array([1]), name: "d.pdf", type: "application/pdf", record: {} });
    await mergePreviewOverlayLayer([
      {
        role: "cover",
        overlay: { id: "o1", page: 1, text: "", x: 0, y: 0, boxW: 0.1, boxH: 0.1, fontSize: 12, color: "#000", kind: "stamp", assetId: "lib", imageBase64: TINY_PNG_BASE64 },
      },
    ]);
    expect(mock.disk.has("ovimg.lib")).toBe(true);

    await clearSubmittalWorkspace({ attachmentIds: [A1], emptyProjectDetailsJson: "[]" });

    expect(readState("sm_attachments_v1")).toBe("[]");
    expect(readState("sm_custom_index_v1")).toBeNull();
    expect(loadPreviewOverlayLayer().items).toEqual([]);
    for (const id of [A1, "sm-custom-index", "sm-live-preview-edit", "ovimg.lib"]) {
      expect(mock.disk.has(id)).toBe(false);
    }
    expect(mock.disk.has("ia.lib")).toBe(true);
    expect(mock.disk.has("cd.doc")).toBe(true);
  });

  it("migrates legacy browser state before cleanup, so upgrading never deletes attachments", async () => {
    await putFile(A1, await makePdfFile(1, "a.pdf"));
    // Attachment list still only in pre-upgrade localStorage.
    localStorage.setItem("sm_attachments_v1", JSON.stringify([{ id: A1, name: "A", status: "attached" }]));
    await cleanupUnusedStoredFiles("startup");
    expect(mock.disk.has(A1)).toBe(true);
    expect(mock.state.has("sm_attachments_v1")).toBe(true);
  });
});
