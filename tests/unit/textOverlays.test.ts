import { describe, expect, it } from "vitest";
import {
  OVERLAY_FONTS,
  OVERLAY_ROTATE_STEP,
  alignedLineX,
  fitOverlayBoxToText,
  isImageOverlay,
  normalizeOverlayRotation,
  overlayFontCss,
  overlayHasBurnableContent,
  resolveOverlayFontId,
  resolveOverlayKind,
  resolveOverlayRotation,
  resolveOverlayTextAlign,
  applyTextOverlaysToPdf,
  type TextOverlay,
} from "@/app/lib/pdf/textOverlays";
import { makePdfFile, pdfPageCount, TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

function textOverlay(partial: Partial<TextOverlay> = {}): TextOverlay {
  return {
    id: "o1",
    page: 1,
    x: 0.1,
    y: 0.1,
    boxW: 0.3,
    boxH: 0.05,
    text: "Hello",
    fontSize: 12,
    color: "#102033",
    ...partial,
  };
}

describe("overlay pure helpers", () => {
  it("exposes font catalog and rotate step", () => {
    expect(OVERLAY_ROTATE_STEP).toBe(15);
    expect(OVERLAY_FONTS.map((f) => f.id)).toEqual(["helvetica", "times", "courier"]);
  });

  it("resolves kind, font, align, and rotation defaults", () => {
    expect(resolveOverlayKind({})).toBe("text");
    expect(resolveOverlayKind({ kind: "stamp" })).toBe("stamp");
    expect(resolveOverlayFontId({})).toBe("helvetica");
    expect(resolveOverlayFontId({ fontFamily: "times" })).toBe("times");
    expect(resolveOverlayTextAlign({})).toBe("left");
    expect(resolveOverlayTextAlign({ textAlign: "center" })).toBe("center");
    expect(resolveOverlayTextAlign({ textAlign: "right" })).toBe("right");
    expect(resolveOverlayTextAlign({ textAlign: "bogus" as "left" })).toBe("left");
    expect(resolveOverlayRotation({})).toBe(0);
    expect(resolveOverlayRotation({ rotation: 45 })).toBe(45);
  });

  it("normalizes rotation into [0, 360)", () => {
    expect(normalizeOverlayRotation(0)).toBe(0);
    expect(normalizeOverlayRotation(360)).toBe(0);
    expect(normalizeOverlayRotation(-15)).toBe(345);
    expect(normalizeOverlayRotation(375)).toBe(15);
  });

  it("detects image overlays and burnable content", () => {
    expect(isImageOverlay({ kind: "signature", imageBase64: "abc" })).toBe(true);
    expect(isImageOverlay({ kind: "stamp", imageBase64: "abc" })).toBe(true);
    expect(isImageOverlay({ kind: "stamp", assetId: "ia-1" })).toBe(true);
    expect(isImageOverlay({ kind: "signature" })).toBe(false);
    expect(isImageOverlay({ kind: "text", imageBase64: "abc" })).toBe(false);

    expect(overlayHasBurnableContent(textOverlay({ text: "  " }))).toBe(false);
    expect(overlayHasBurnableContent(textOverlay({ text: "x" }))).toBe(true);
    expect(
      overlayHasBurnableContent(
        textOverlay({ kind: "signature", imageBase64: TINY_PNG_BASE64, text: "" }),
      ),
    ).toBe(true);
    expect(
      overlayHasBurnableContent(
        textOverlay({ kind: "stamp", assetId: "ia-1", text: "" }),
      ),
    ).toBe(true);
  });

  it("aligns line X within a box", () => {
    expect(alignedLineX("left", 10, 2, 100, 40)).toBe(12);
    expect(alignedLineX("center", 10, 2, 100, 40)).toBe(12 + 30);
    expect(alignedLineX("right", 10, 2, 100, 40)).toBe(12 + 60);
  });

  it("maps font id to CSS stacks", () => {
    expect(overlayFontCss({ fontFamily: "courier" })).toContain("Courier");
    expect(overlayFontCss({})).toContain("Helvetica");
  });

  it("fits an overlay box to text within page bounds", () => {
    const box = fitOverlayBoxToText(
      { text: "Short", fontSize: 14, x: 0.05, y: 0.05 },
      612,
      792,
    );
    expect(box.boxW).toBeGreaterThan(0);
    expect(box.boxH).toBeGreaterThan(0);
    expect(box.boxW).toBeLessThanOrEqual(0.98 - 0.05);
    expect(box.boxH).toBeLessThanOrEqual(0.98 - 0.05);
  });

  it("fits multi-line text with larger height", () => {
    const single = fitOverlayBoxToText(
      { text: "One", fontSize: 12, x: 0, y: 0 },
      612,
      792,
    );
    const multi = fitOverlayBoxToText(
      { text: "One\nTwo\nThree", fontSize: 12, x: 0, y: 0 },
      612,
      792,
    );
    expect(multi.boxH).toBeGreaterThan(single.boxH);
  });
});

describe("applyTextOverlaysToPdf", () => {
  it("returns the original file when overlays are empty or blank", async () => {
    const file = await makePdfFile(1, "blank-overlay.pdf");
    const result = await applyTextOverlaysToPdf(file, [
      textOverlay({ text: "   " }),
    ]);
    expect(result.stillOverLimit).toBe(false);
    expect(await pdfPageCount(result.file)).toBe(1);
    expect(result.file.size).toBe(file.size);
  });

  it("burns text overlays into a non-encrypted PDF", async () => {
    const file = await makePdfFile(2, "edit-me.pdf");
    const result = await applyTextOverlaysToPdf(file, [
      textOverlay({
        page: 1,
        text: "Cover label",
        backgroundColor: "#ffffff",
        bold: true,
        underline: true,
        textAlign: "center",
        borderWidth: 1,
        borderColor: "#06373A",
        rotation: 15,
      }),
      textOverlay({
        page: 2,
        text: "Page two note",
        fontFamily: "times",
        italic: true,
      }),
      // Out-of-range page is skipped
      textOverlay({ page: 99, text: "ignored" }),
    ]);
    expect(result.file.type).toBe("application/pdf");
    expect(await pdfPageCount(result.file)).toBe(2);
    expect(result.file.size).toBeGreaterThan(0);
  });

  it("burns a PNG signature with optional date line", async () => {
    const file = await makePdfFile(1);
    const result = await applyTextOverlaysToPdf(file, [
      textOverlay({
        kind: "signature",
        text: "",
        imageBase64: TINY_PNG_BASE64,
        imageMime: "image/png",
        dateText: "2026-01-15",
        boxW: 0.25,
        boxH: 0.12,
      }),
    ]);
    expect(await pdfPageCount(result.file)).toBe(1);
  });
});
