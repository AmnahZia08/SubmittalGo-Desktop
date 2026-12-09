import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("electron preload bridge contract", () => {
  it("exposes the desktop API surface expected by app/lib/desktop/bridge.ts", () => {
    const preload = fs.readFileSync(
      path.resolve(__dirname, "../../electron/preload.cjs"),
      "utf8",
    );
    for (const method of [
      "isDesktop",
      "getUserDataPath",
      "getState",
      "setState",
      "removeState",
      "writeStoredFile",
      "readStoredFile",
      "deleteStoredFile",
      "listStoredFileIds",
      "listStoredFiles",
      "cleanupStoredFiles",
      "openPdf",
      "savePdf",
      "listSystemFonts",
      "readFontFile",
      "openFont",
      "openExternal",
      "showItemInFolder",
      "closeWindow",
      "desktop:confirm",
    ]) {
      expect(preload).toContain(method);
    }
    expect(preload).toContain("submittalDesktop");
  });
});
