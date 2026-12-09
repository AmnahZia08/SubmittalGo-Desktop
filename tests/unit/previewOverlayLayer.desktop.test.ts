import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyStoredOverlayLayerToPdf,
  ensureLegacyPreviewStateMigrated,
  loadPreviewOverlayLayer,
  mergePreviewOverlayLayer,
  PREVIEW_OVERLAY_LAYER_KEY,
  resetPreviewOverlayMigrationForTests,
  resolveOverlayImages,
} from "@/app/lib/pdf/previewOverlayLayer";
import {
  removeImageAsset,
  resetOverlayImageCacheForTests,
} from "@/app/lib/imageAssets";
import { utf8ToBase64, writeDiskRecord } from "@/app/lib/desktop/diskRecordStore";
import type { TextOverlay } from "@/app/lib/pdf/textOverlays";
import { installDesktopMock } from "../helpers/desktopMock";
import { makePdfFile, TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

function stampOverlay(partial: Partial<TextOverlay> = {}): TextOverlay {
  return {
    id: "s1",
    page: 1,
    text: "",
    x: 0.3,
    y: 0.4,
    boxW: 0.2,
    boxH: 0.1,
    fontSize: 12,
    color: "#102033",
    kind: "stamp",
    assetId: "asset-1",
    imageBase64: TINY_PNG_BASE64,
    imageMime: "image/png",
    ...partial,
  };
}

async function addLibraryStamp(id: string) {
  await writeDiskRecord({
    prefix: "ia",
    id,
    dataBase64: TINY_PNG_BASE64,
    name: "Company stamp",
    type: "image/png",
    record: { id, kind: "stamp", name: "Company stamp", mimeType: "image/png", addedAt: 1 },
  });
}

describe("preview overlay layer on desktop", () => {
  let mock: ReturnType<typeof installDesktopMock>;

  beforeEach(() => {
    mock = installDesktopMock();
    resetOverlayImageCacheForTests();
    resetPreviewOverlayMigrationForTests();
  });

  afterEach(() => {
    mock.uninstall();
  });

  it("stores the layer in durable state, not localStorage, and survives a relaunch", async () => {
    await mergePreviewOverlayLayer([
      { role: "cover", overlay: { ...stampOverlay(), kind: "text", text: "Approved", assetId: undefined, imageBase64: undefined } },
    ]);
    expect(localStorage.getItem(PREVIEW_OVERLAY_LAYER_KEY)).toBeNull();
    expect(mock.state.has(PREVIEW_OVERLAY_LAYER_KEY)).toBe(true);

    // Relaunch on a different port: localStorage is a fresh origin, state is not.
    localStorage.clear();
    sessionStorage.clear();
    const relaunched = installDesktopMock({ disk: mock.disk, state: mock.state });
    expect(loadPreviewOverlayLayer().items[0]?.overlay.text).toBe("Approved");
    relaunched.uninstall();
  });

  it("keeps placed stamps after the library asset is deleted", async () => {
    await addLibraryStamp("asset-1");
    await mergePreviewOverlayLayer([{ role: "cover", overlay: stampOverlay() }]);

    const stored = JSON.parse(mock.state.get(PREVIEW_OVERLAY_LAYER_KEY)!);
    expect(stored.items[0].overlay.imageBase64).toBeUndefined();
    expect(stored.items[0].overlay.imageRef).toBe("asset-1");
    expect(mock.disk.has("ovimg.asset-1")).toBe(true);

    await removeImageAsset("asset-1");
    expect(mock.disk.has("ia.asset-1")).toBe(false);
    resetOverlayImageCacheForTests();

    const [resolved] = await resolveOverlayImages(
      loadPreviewOverlayLayer().items.map((i) => i.overlay),
    );
    expect(resolved?.imageBase64).toBe(TINY_PNG_BASE64);

    const fresh = await makePdfFile(1, "fresh.pdf");
    const applied = await applyStoredOverlayLayerToPdf(fresh, [{ role: "cover" }]);
    expect(applied.hasLayerEdits).toBe(true);
    expect(applied.file.size).toBeGreaterThan(fresh.size);
  });

  it("retries a briefly locked stamp image instead of dropping it", async () => {
    await mergePreviewOverlayLayer([{ role: "cover", overlay: stampOverlay() }]);
    resetOverlayImageCacheForTests();
    mock.failNextReads("ovimg.asset-1", 2);
    const [resolved] = await resolveOverlayImages(
      loadPreviewOverlayLayer().items.map((i) => i.overlay),
    );
    expect(resolved?.imageBase64).toBe(TINY_PNG_BASE64);
  });

  it("fails loudly (never burns a blank) when a stamp image stays unreadable", async () => {
    await mergePreviewOverlayLayer([{ role: "cover", overlay: stampOverlay() }]);
    resetOverlayImageCacheForTests();
    mock.failNextReads("ovimg.asset-1", 50);
    const fresh = await makePdfFile(1, "fresh.pdf");
    await expect(applyStoredOverlayLayerToPdf(fresh, [{ role: "cover" }])).rejects.toThrow();
  });

  it("migrates the 0.1.4 disk overlay record into durable state once", async () => {
    const legacy = JSON.stringify({
      version: 1,
      items: [{ role: "cover", overlay: { ...stampOverlay(), kind: "text", text: "Legacy", imageBase64: undefined, assetId: undefined } }],
    });
    await writeDiskRecord({
      prefix: "meta",
      id: "overlay-layer",
      dataBase64: utf8ToBase64(legacy),
      name: "overlay-layer.json",
      type: "application/json",
      record: { kind: "json-meta" },
    });
    await writeDiskRecord({
      prefix: "meta",
      id: "staged-flag",
      dataBase64: utf8ToBase64("1"),
      name: "staged-flag.json",
      type: "application/json",
      record: { kind: "json-meta" },
    });

    await ensureLegacyPreviewStateMigrated();
    expect(loadPreviewOverlayLayer().items[0]?.overlay.text).toBe("Legacy");
    expect(mock.disk.has("meta.overlay-layer")).toBe(false);
    expect(mock.disk.has("meta.staged-flag")).toBe(false);
  });

  it("migrates a legacy localStorage layer into durable state on first read", async () => {
    const legacy = JSON.stringify({
      version: 1,
      items: [{ role: "cover", overlay: { ...stampOverlay(), kind: "text", text: "From localStorage", imageBase64: undefined, assetId: undefined } }],
    });
    localStorage.setItem(PREVIEW_OVERLAY_LAYER_KEY, legacy);
    expect(loadPreviewOverlayLayer().items[0]?.overlay.text).toBe("From localStorage");
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.state.get(PREVIEW_OVERLAY_LAYER_KEY)).toBe(legacy);
    expect(localStorage.getItem(PREVIEW_OVERLAY_LAYER_KEY)).toBeNull();
  });
});
