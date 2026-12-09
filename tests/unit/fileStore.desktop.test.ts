import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteFile, getFile, putFile, resetFileStoreForTests } from "@/app/lib/fileStore";
import { bytesToBase64, fileToBase64, type DesktopApi } from "@/app/lib/desktop/bridge";
import { makePdfFile } from "../helpers/pdfFixtures";

describe("fileStore desktop disk backing", () => {
  afterEach(() => {
    delete window.submittalDesktop;
  });

  function mockDesktop(store: Map<string, { dataBase64: string; name: string; type: string }>) {
    const api: DesktopApi = {
      isDesktop: true,
      getUserDataPath: vi.fn(async () => "/tmp"),
      writeStoredFile: vi.fn(async ({ id, data, dataBase64: legacy, name, type }) => {
        const dataBase64 = legacy ?? bytesToBase64(data!);
        store.set(id, {
          dataBase64,
          name: name || `${id}.pdf`,
          type: type || "application/pdf",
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

  it("writes and reads via the desktop disk API (not only IndexedDB)", async () => {
    const disk = new Map<string, { dataBase64: string; name: string; type: string }>();
    const api = mockDesktop(disk);
    const file = await makePdfFile(1, "disk.pdf");

    await putFile("sm-live-preview-edit", file);

    expect(api.writeStoredFile).toHaveBeenCalled();
    expect(disk.has("sm-live-preview-edit")).toBe(true);
    expect(disk.get("sm-live-preview-edit")!.dataBase64).toBe(await fileToBase64(file));

    // Same page: served from the in-memory cache, no disk round-trip.
    const cached = await getFile("sm-live-preview-edit");
    expect(cached!.size).toBe(file.size);
    expect(api.readStoredFile).not.toHaveBeenCalled();

    // Fresh page load (empty cache): read from disk as raw bytes.
    resetFileStoreForTests();
    const loaded = await getFile("sm-live-preview-edit");
    expect(loaded).not.toBeNull();
    expect(loaded!.size).toBe(file.size);
    expect(api.readStoredFile).toHaveBeenCalledWith({ id: "sm-live-preview-edit" });
  });

  it("sends raw bytes (not base64) to the main process", async () => {
    const disk = new Map<string, { dataBase64: string; name: string; type: string }>();
    const api = mockDesktop(disk);
    await putFile("raw", await makePdfFile(1, "raw.pdf"));
    const payload = vi.mocked(api.writeStoredFile).mock.calls[0]![0];
    expect(payload.data).toBeInstanceOf(Uint8Array);
    expect(payload.dataBase64).toBeUndefined();
  });

  it("reads each attachment from disk once across repeated preview rebuilds", async () => {
    const { installDesktopMock } = await import("../helpers/desktopMock");
    const mock = installDesktopMock();
    await putFile("att", await makePdfFile(3, "att.pdf"));
    resetFileStoreForTests();
    for (let i = 0; i < 5; i++) expect(await getFile("att")).not.toBeNull();
    expect(mock.api.readStoredFile).toHaveBeenCalledTimes(1);
    await deleteFile("att");
    expect(await getFile("att")).toBeNull();
  });

  it("loads from disk when IndexedDB no longer has the file", async () => {
    const disk = new Map<string, { dataBase64: string; name: string; type: string }>();
    mockDesktop(disk);
    const file = await makePdfFile(2, "staged.pdf");
    disk.set("sm-live-preview-edit", {
      dataBase64: await fileToBase64(file),
      name: "staged.pdf",
      type: "application/pdf",
    });

    const loaded = await getFile("sm-live-preview-edit");
    expect(loaded).not.toBeNull();
    expect(loaded!.size).toBe(file.size);
  });

  it("fails putFile when desktop disk write fails", async () => {
    window.submittalDesktop = {
      isDesktop: true,
      getUserDataPath: vi.fn(),
      writeStoredFile: vi.fn(async () => ({ ok: false, message: "disk full" })),
      readStoredFile: vi.fn(),
      deleteStoredFile: vi.fn(),
      listStoredFileIds: vi.fn(),
      openPdf: vi.fn(),
      savePdf: vi.fn(),
      listSystemFonts: vi.fn(),
      readFontFile: vi.fn(),
      openFont: vi.fn(),
      openExternal: vi.fn(),
      showItemInFolder: vi.fn(),
      closeWindow: vi.fn(),
    };
    await expect(putFile("x", await makePdfFile(1))).rejects.toThrow(/disk full/);
  });

  it("deleteFile removes the desktop disk copy", async () => {
    const disk = new Map<string, { dataBase64: string; name: string; type: string }>();
    const api = mockDesktop(disk);
    await putFile("att-1", await makePdfFile(1));
    expect(disk.has("att-1")).toBe(true);
    await deleteFile("att-1");
    expect(api.deleteStoredFile).toHaveBeenCalledWith({ id: "att-1" });
    expect(disk.has("att-1")).toBe(false);
  });

  it("throws on a persistent read error instead of reporting the file as missing", async () => {
    const { installDesktopMock } = await import("../helpers/desktopMock");
    const { StoredFileReadError } = await import("@/app/lib/fileStore");
    const mock = installDesktopMock();
    await putFile("locked", await makePdfFile(1, "locked.pdf"));
    resetFileStoreForTests();
    mock.failNextReads("locked", 50);
    await expect(getFile("locked")).rejects.toBeInstanceOf(StoredFileReadError);
  });

  it("recovers from a brief file lock", async () => {
    const { installDesktopMock } = await import("../helpers/desktopMock");
    const mock = installDesktopMock();
    await putFile("blip", await makePdfFile(2, "blip.pdf"));
    resetFileStoreForTests();
    mock.failNextReads("blip", 2);
    const file = await getFile("blip");
    expect(file).not.toBeNull();
  });

  it("returns null only when the file truly does not exist", async () => {
    const { installDesktopMock } = await import("../helpers/desktopMock");
    installDesktopMock();
    expect(await getFile("never-written")).toBeNull();
  });
});
