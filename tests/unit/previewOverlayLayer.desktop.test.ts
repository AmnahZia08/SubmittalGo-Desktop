import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPreviewOverlayLayer,
  hydratePreviewPersistenceFromDisk,
  loadPreviewOverlayLayer,
  mergePreviewOverlayLayer,
} from "@/app/lib/pdf/previewOverlayLayer";
import {
  clearStagedPreviewEdit,
  hasStagedPreviewEditFlag,
  hydrateStagedPreviewFlagFromDisk,
  markStagedPreviewEdit,
  STAGED_PREVIEW_FLAG_KEY,
} from "@/app/lib/pdf/pdfEditNav";
import type { DesktopApi } from "@/app/lib/desktop/bridge";
import { base64ToUtf8, utf8ToBase64 } from "@/app/lib/desktop/diskRecordStore";
import type { TextOverlay } from "@/app/lib/pdf/textOverlays";

type DiskRow = {
  dataBase64: string;
  name: string;
  type: string;
  record?: Record<string, unknown>;
};

describe("preview overlay + staged flag desktop disk", () => {
  afterEach(async () => {
    delete window.submittalDesktop;
    await clearPreviewOverlayLayer();
    await clearStagedPreviewEdit();
  });

  function mockDesktop(store: Map<string, DiskRow>) {
    const api: DesktopApi = {
      isDesktop: true,
      getUserDataPath: vi.fn(async () => "/tmp"),
      writeStoredFile: vi.fn(async ({ id, dataBase64, name, type, record }) => {
        store.set(id, {
          dataBase64,
          name: name || id,
          type: type || "application/json",
          record,
        });
        return { ok: true };
      }),
      readStoredFile: vi.fn(async ({ id }) => {
        const hit = store.get(id);
        if (!hit) return { ok: false, missing: true };
        return { ok: true, ...hit };
      }),
      deleteStoredFile: vi.fn(async ({ id }) => {
        store.delete(id);
        return { ok: true };
      }),
      listStoredFileIds: vi.fn(async () => ({ ok: true, ids: [...store.keys()] })),
      openPdf: vi.fn(),
      savePdf: vi.fn(),
      listSystemFonts: vi.fn(),
      readFontFile: vi.fn(),
      openFont: vi.fn(),
      openExternal: vi.fn(),
      showItemInFolder: vi.fn(),
      closeWindow: vi.fn(),
    };
    window.submittalDesktop = api;
    return api;
  }

  function textOverlay(): TextOverlay {
    return {
      id: "t1",
      page: 1,
      text: "Disk text",
      x: 0.1,
      y: 0.2,
      boxW: 0.3,
      boxH: 0.05,
      fontSize: 12,
      color: "#102033",
    };
  }

  it("writes overlay layer JSON to disk and hydrates after localStorage wipe", async () => {
    const disk = new Map<string, DiskRow>();
    mockDesktop(disk);

    await mergePreviewOverlayLayer([
      { role: "cover", overlay: textOverlay() },
    ]);
    expect(disk.has("meta.overlay-layer")).toBe(true);

    localStorage.clear();
    expect(loadPreviewOverlayLayer().items).toHaveLength(0);

    await hydratePreviewPersistenceFromDisk();
    expect(loadPreviewOverlayLayer().items).toHaveLength(1);
    expect(loadPreviewOverlayLayer().items[0]?.overlay.text).toBe("Disk text");
  });

  it("writes staged flag to disk and restores it on hydrate", async () => {
    const disk = new Map<string, DiskRow>();
    mockDesktop(disk);

    await markStagedPreviewEdit();
    expect(disk.has("meta.staged-flag")).toBe(true);
    expect(base64ToUtf8(disk.get("meta.staged-flag")!.dataBase64)).toBe("1");

    localStorage.removeItem(STAGED_PREVIEW_FLAG_KEY);
    expect(hasStagedPreviewEditFlag()).toBe(false);

    await hydrateStagedPreviewFlagFromDisk();
    expect(hasStagedPreviewEditFlag()).toBe(true);
  });

  it("migrates localStorage overlay layer onto empty disk", async () => {
    const disk = new Map<string, DiskRow>();
    mockDesktop(disk);

    // Seed local only (no disk write) by writing localStorage directly.
    localStorage.setItem(
      "sm_preview_overlay_layer_v1",
      JSON.stringify({
        version: 1,
        items: [{ role: "cover", overlay: textOverlay() }],
      }),
    );

    await hydratePreviewPersistenceFromDisk();
    expect(disk.has("meta.overlay-layer")).toBe(true);
    expect(utf8ToBase64).toBeTypeOf("function");
  });
});
