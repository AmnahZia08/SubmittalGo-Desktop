import { afterEach, describe, expect, it, vi } from "vitest";
import {
  base64ToFile,
  fileToBase64,
  getDesktopApi,
  isDesktopApp,
} from "@/app/lib/desktop/bridge";

describe("desktop bridge", () => {
  afterEach(() => {
    delete window.submittalDesktop;
  });

  it("returns null / false when Electron API is absent", () => {
    expect(getDesktopApi()).toBeNull();
    expect(isDesktopApp()).toBe(false);
  });

  it("detects the desktop API when injected", () => {
    const api = {
      isDesktop: true as const,
      getUserDataPath: vi.fn(),
      writeStoredFile: vi.fn(),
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
    window.submittalDesktop = api;
    expect(getDesktopApi()).toBe(api);
    expect(isDesktopApp()).toBe(true);
  });

  it("round-trips base64 ↔ File", async () => {
    const original = new File([new Uint8Array([1, 2, 3, 250])], "chunk.bin", {
      type: "application/octet-stream",
    });
    const b64 = await fileToBase64(original);
    expect(btoa).toBeTypeOf("function");
    const restored = base64ToFile(b64, "chunk.bin", "application/octet-stream");
    expect(restored.name).toBe("chunk.bin");
    expect(restored.type).toBe("application/octet-stream");
    expect(new Uint8Array(await restored.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 250]),
    );
  });

  it("defaults base64ToFile type to application/pdf", () => {
    const file = base64ToFile(btoa("pdf"), "out.pdf");
    expect(file.type).toBe("application/pdf");
  });
});
