import { afterEach, describe, expect, it, vi } from "vitest";
import { imageObjectUrl } from "@/app/lib/imageObjectUrl";
import { TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

describe("imageObjectUrl", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates one short blob URL per image and reuses it", () => {
    const create = vi.fn(() => "blob:mock-1");
    vi.stubGlobal("URL", Object.assign(globalThis.URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const a = imageObjectUrl(TINY_PNG_BASE64, "image/png");
    const b = imageObjectUrl(TINY_PNG_BASE64, "image/png");
    expect(a).toBe("blob:mock-1");
    expect(b).toBe(a);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
