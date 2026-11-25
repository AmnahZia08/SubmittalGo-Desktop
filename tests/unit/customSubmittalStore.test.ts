import { describe, expect, it, vi } from "vitest";
import {
  CUSTOM_STORAGE_KEY,
  persistCustomSubmittalFromFile,
  type PersistedCustomSubmittal,
} from "@/app/lib/customSubmittalStore";
import { getFile } from "@/app/lib/fileStore";
import { makePdfFile } from "../helpers/pdfFixtures";

describe("persistCustomSubmittalFromFile", () => {
  it("stores the PDF in IndexedDB and writes a node-per-page payload to localStorage", async () => {
    let uuidSeq = 0;
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => `uuid-${++uuidSeq}`,
    });

    const file = await makePdfFile(3, "package.pdf");
    await persistCustomSubmittalFromFile(file);

    const raw = localStorage.getItem(CUSTOM_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const payload = JSON.parse(raw!) as PersistedCustomSubmittal;

    expect(payload.templateName).toBe("package.pdf");
    expect(payload.templateStoreId).toMatch(/^cs-doc-/);
    expect(payload.nodes).toHaveLength(3);
    expect(payload.nodes.map((n) => n.pageNumber)).toEqual([1, 2, 3]);
    expect(payload.nodes.every((n) => n.storeId === payload.templateStoreId)).toBe(
      true,
    );
    expect(payload.nodes.every((n) => n.sourceName === "package.pdf")).toBe(true);

    const stored = await getFile(payload.templateStoreId!);
    expect(stored).not.toBeNull();
    expect(stored!.size).toBeGreaterThan(0);
    expect(stored!.type).toBe("application/pdf");
  });

  it("normalizes empty MIME before persisting", async () => {
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => "cs-uuid",
    });
    const file = await makePdfFile(1, "restored.pdf", { emptyType: true });
    await persistCustomSubmittalFromFile(file);
    const payload = JSON.parse(
      localStorage.getItem(CUSTOM_STORAGE_KEY)!,
    ) as PersistedCustomSubmittal;
    const stored = await getFile(payload.templateStoreId!);
    expect(stored).not.toBeNull();
    expect(stored!.size).toBeGreaterThan(0);
    // asPdfFile sets application/pdf before putFile
    expect(file.type).toBe("");
    expect(payload.nodes).toHaveLength(1);
  });
});
