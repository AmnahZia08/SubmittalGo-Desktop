import { bytesToBase64 } from "@/app/lib/desktop/bridge";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteDiskRecord,
  diskRecordId,
  listDiskRecords,
  parseDiskRecordId,
  writeDiskRecord,
} from "@/app/lib/desktop/diskRecordStore";
import type { DesktopApi } from "@/app/lib/desktop/bridge";

describe("diskRecordStore", () => {
  afterEach(() => {
    delete window.submittalDesktop;
  });

  it("builds and parses prefixed ids", () => {
    expect(diskRecordId("ia", "abc")).toBe("ia.abc");
    expect(parseDiskRecordId("ia", "ia.abc")).toBe("abc");
    expect(parseDiskRecordId("ia", "cd.abc")).toBeNull();
  });

  it("lists only matching prefix records", async () => {
    const store = new Map<
      string,
      { dataBase64: string; name: string; type: string; record?: Record<string, unknown> }
    >();
    const api: DesktopApi = {
      isDesktop: true,
      getUserDataPath: vi.fn(),
      writeStoredFile: vi.fn(async (p) => {
        store.set(p.id, {
          dataBase64: p.dataBase64 ?? bytesToBase64(p.data!),
          name: p.name || p.id,
          type: p.type || "application/octet-stream",
          record: p.record,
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

    await writeDiskRecord({
      prefix: "ia",
      id: "1",
      dataBase64: btoa("a"),
      name: "a.png",
      type: "image/png",
      record: { kind: "stamp" },
    });
    await writeDiskRecord({
      prefix: "cd",
      id: "2",
      dataBase64: btoa("b"),
      name: "b.pdf",
      type: "application/pdf",
      record: { fileName: "b.pdf" },
    });

    const images = await listDiskRecords("ia");
    expect(images).toHaveLength(1);
    expect(images[0]?.id).toBe("1");

    await deleteDiskRecord("ia", "1");
    expect(await listDiskRecords("ia")).toHaveLength(0);
    expect(await listDiskRecords("cd")).toHaveLength(1);
  });
});
