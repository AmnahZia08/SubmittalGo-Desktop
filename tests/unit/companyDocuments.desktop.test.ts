import { bytesToBase64 } from "@/app/lib/desktop/bridge";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addCompanyDocuments,
  listCompanyDocuments,
  loadCompanyDocument,
  removeCompanyDocument,
} from "@/app/lib/companyDocuments";
import type { DesktopApi } from "@/app/lib/desktop/bridge";
import { makePdfFile } from "../helpers/pdfFixtures";

type DiskRow = {
  dataBase64: string;
  name: string;
  type: string;
  record?: Record<string, unknown>;
};

describe("companyDocuments desktop disk backing", () => {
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
          type: type || "application/pdf",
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

  it("adds, lists, loads, and removes company PDFs via disk", async () => {
    const disk = new Map<string, DiskRow>();
    mockDesktop(disk);
    let n = 0;
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => `doc-${++n}`,
    });

    const zebra = await makePdfFile(1, "zebra-cert.pdf");
    const alpha = await makePdfFile(1, "alpha-cert.pdf");
    const { added } = await addCompanyDocuments([zebra, alpha]);
    expect(added).toHaveLength(2);
    expect([...disk.keys()].every((k) => k.startsWith("cd."))).toBe(true);

    const listed = await listCompanyDocuments();
    expect(listed.map((d) => d.label)).toEqual(["Alpha Cert", "Zebra Cert"]);

    const file = await loadCompanyDocument(listed[0]!.id);
    expect(file.name).toBe("alpha-cert.pdf");
    expect(file.type).toBe("application/pdf");

    await removeCompanyDocument(listed[0]!.id);
    expect(await listCompanyDocuments()).toHaveLength(1);
  });

  it("fails add when disk write fails", async () => {
    window.submittalDesktop = {
      isDesktop: true,
      getUserDataPath: vi.fn(),
      writeStoredFile: vi.fn(async () => ({ ok: false, message: "disk full" })),
      readStoredFile: vi.fn(),
      deleteStoredFile: vi.fn(),
      listStoredFileIds: vi.fn(async () => ({ ok: true, ids: [] })),
      openPdf: vi.fn(),
      savePdf: vi.fn(),
      listSystemFonts: vi.fn(),
      readFontFile: vi.fn(),
      openFont: vi.fn(),
      openExternal: vi.fn(),
      showItemInFolder: vi.fn(),
      closeWindow: vi.fn(),
    };
    await expect(
      addCompanyDocuments([await makePdfFile(1, "a.pdf")]),
    ).rejects.toThrow(/disk full/);
  });

  it("lists company documents without reading their PDF bytes", async () => {
    const { installDesktopMock } = await import("../helpers/desktopMock");
    const mock = installDesktopMock();
    await addCompanyDocuments([await makePdfFile(2, "big-cert.pdf")]);
    vi.mocked(mock.api.readStoredFile).mockClear();

    const listed = await listCompanyDocuments();
    expect(listed.map((d) => d.label)).toEqual(["Big Cert"]);
    expect(mock.api.readStoredFile).not.toHaveBeenCalled();

    const file = await loadCompanyDocument(listed[0]!.id);
    expect(file.size).toBeGreaterThan(0);
    expect(mock.api.readStoredFile).toHaveBeenCalledTimes(1);
  });
});
