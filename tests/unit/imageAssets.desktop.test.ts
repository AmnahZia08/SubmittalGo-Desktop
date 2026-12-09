import { bytesToBase64 } from "@/app/lib/desktop/bridge";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listImageAssets, removeImageAsset } from "@/app/lib/imageAssets";
import type { DesktopApi } from "@/app/lib/desktop/bridge";
import { TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

type DiskRow = {
  dataBase64: string;
  name: string;
  type: string;
  record?: Record<string, unknown>;
};

describe("imageAssets desktop disk backing", () => {
  afterEach(() => {
    delete window.submittalDesktop;
  });

  function mockDesktop(store: Map<string, DiskRow>) {
    const api: DesktopApi = {
      isDesktop: true,
      getUserDataPath: vi.fn(async () => "/tmp"),
      writeStoredFile: vi.fn(async ({ id, data, dataBase64: legacy, name, type, record }) => {
        const dataBase64 = legacy ?? bytesToBase64(data!);
        store.set(id, {
          dataBase64,
          name: name || id,
          type: type || "image/png",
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

  it("stores and lists stamps/signatures from disk", async () => {
    const disk = new Map<string, DiskRow>();
    const api = mockDesktop(disk);

    // Bypass ML/canvas by seeding via write API then listing through listImageAssets
    // after a remove/add cycle that uses prepared PNG path.
    // Seed as if addImageAssets already wrote:
    await api.writeStoredFile({
      id: "ia.sig-1",
      dataBase64: TINY_PNG_BASE64,
      name: "Alice",
      type: "image/png",
      record: {
        id: "sig-1",
        kind: "signature",
        name: "Alice",
        mimeType: "image/png",
        addedAt: 200,
      },
    });
    await api.writeStoredFile({
      id: "ia.stamp-1",
      dataBase64: TINY_PNG_BASE64,
      name: "Approved",
      type: "image/png",
      record: {
        id: "stamp-1",
        kind: "stamp",
        name: "Approved",
        mimeType: "image/png",
        addedAt: 100,
      },
    });

    const signatures = await listImageAssets("signature");
    expect(signatures).toHaveLength(1);
    expect(signatures[0]?.id).toBe("sig-1");
    expect(signatures[0]?.dataBase64).toBe(TINY_PNG_BASE64);

    const stamps = await listImageAssets("stamp");
    expect(stamps).toHaveLength(1);

    await removeImageAsset("sig-1");
    expect(disk.has("ia.sig-1")).toBe(false);
    expect(await listImageAssets("signature")).toHaveLength(0);
  });

  it("prefers disk over empty IndexedDB for library listing", async () => {
    const disk = new Map<string, DiskRow>();
    mockDesktop(disk);
    disk.set("ia.only-disk", {
      dataBase64: TINY_PNG_BASE64,
      name: "DiskSig",
      type: "image/png",
      record: {
        id: "only-disk",
        kind: "signature",
        name: "DiskSig",
        mimeType: "image/png",
        addedAt: 50,
      },
    });

    const listed = await listImageAssets("signature");
    expect(listed.map((a) => a.id)).toEqual(["only-disk"]);
  });
});
