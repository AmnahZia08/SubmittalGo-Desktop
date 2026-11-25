import { describe, expect, it, vi } from "vitest";
import {
  expandHitToLineRun,
  expandHitToParagraph,
  hitTestText,
  overlayFromTextHit,
  type PdfTextHit,
} from "@/app/lib/pdf/pdfTextHits";

function hit(partial: Partial<PdfTextHit> & Pick<PdfTextHit, "id" | "text">): PdfTextHit {
  return {
    x: 0.1,
    y: 0.1,
    boxW: 0.1,
    boxH: 0.02,
    fontSize: 12,
    fontName: "Helvetica",
    ...partial,
  };
}

describe("hitTestText", () => {
  it("returns null when the point misses every hit", () => {
    const hits = [hit({ id: "a", text: "A", x: 0.2, y: 0.2, boxW: 0.1, boxH: 0.05 })];
    expect(hitTestText(hits, 0.05, 0.05)).toBeNull();
  });

  it("prefers the smallest-area hit containing the point", () => {
    const outer = hit({ id: "outer", text: "OUTER", x: 0.1, y: 0.1, boxW: 0.4, boxH: 0.2 });
    const inner = hit({ id: "inner", text: "IN", x: 0.15, y: 0.12, boxW: 0.1, boxH: 0.05 });
    expect(hitTestText([outer, inner], 0.18, 0.14)?.id).toBe("inner");
  });
});

describe("expandHitToLineRun", () => {
  it("joins neighboring runs on the same row and inserts word spaces", () => {
    const hits = [
      hit({ id: "1", text: "Hello", x: 0.1, y: 0.2, boxW: 0.08, boxH: 0.02 }),
      hit({ id: "2", text: "World", x: 0.2, y: 0.2, boxW: 0.08, boxH: 0.02 }),
    ];
    const line = expandHitToLineRun(hits, hits[0]!);
    expect(line.text).toBe("Hello World");
    expect(line.x).toBeCloseTo(0.1);
    expect(line.boxW).toBeGreaterThan(0.15);
  });

  it("does not bridge wide table gutters into one cell", () => {
    const hits = [
      hit({ id: "a", text: "CellA", x: 0.05, y: 0.3, boxW: 0.1, boxH: 0.02 }),
      hit({ id: "b", text: "CellB", x: 0.55, y: 0.3, boxW: 0.1, boxH: 0.02 }),
    ];
    const line = expandHitToLineRun(hits, hits[0]!);
    expect(line.text).toBe("CellA");
  });

  it("returns the seed when the band is empty after filtering", () => {
    const seed = hit({ id: "solo", text: "Solo" });
    expect(expandHitToLineRun([], seed)).toEqual(seed);
  });
});

describe("expandHitToParagraph", () => {
  it("keeps table cells as a single line when neighbors share the row", () => {
    const hits = [
      hit({ id: "a", text: "Left", x: 0.05, y: 0.2, boxW: 0.15, boxH: 0.02 }),
      hit({ id: "b", text: "Right", x: 0.5, y: 0.2, boxW: 0.15, boxH: 0.02 }),
    ];
    const para = expandHitToParagraph(hits, hits[0]!);
    expect(para.text).toBe("Left");
  });

  it("stacks consecutive prose lines into a paragraph", () => {
    // Two full-width lines stacked vertically with no same-row neighbors.
    const hits = [
      hit({
        id: "l1a",
        text: "First",
        x: 0.1,
        y: 0.2,
        boxW: 0.12,
        boxH: 0.02,
        fontSize: 12,
      }),
      hit({
        id: "l1b",
        text: "line of prose here",
        x: 0.23,
        y: 0.2,
        boxW: 0.27,
        boxH: 0.02,
        fontSize: 12,
      }),
      hit({
        id: "l2",
        text: "Second line of prose here",
        x: 0.1,
        y: 0.225,
        boxW: 0.4,
        boxH: 0.02,
        fontSize: 12,
      }),
    ];
    const para = expandHitToParagraph(hits, hits[0]!);
    expect(para.text).toContain("\n");
    expect(para.text).toMatch(/First/);
    expect(para.text).toMatch(/Second line of prose here/);
  });
});

describe("overlayFromTextHit", () => {
  it("builds a covering overlay with white background and nudged Y", () => {
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => "overlay-uuid",
    });

    const overlay = overlayFromTextHit(
      2,
      hit({
        id: "t",
        text: "  Spec  Sheet  ",
        x: 0.2,
        y: 0.1,
        boxW: 0.2,
        boxH: 0.03,
        fontSize: 14,
        fontName: "Times-BoldItalic",
      }),
      612,
      792,
    );

    expect(overlay.id).toBe("overlay-uuid");
    expect(overlay.page).toBe(2);
    expect(overlay.text).toBe("Spec Sheet");
    expect(overlay.backgroundColor).toBe("#ffffff");
    expect(overlay.fontFamily).toBe("times");
    expect(overlay.bold).toBe(true);
    expect(overlay.italic).toBe(true);
    expect(overlay.y).toBeGreaterThan(0.1);
    expect(overlay.fontSize).toBe(13);
  });

  it("guesses courier from monospace font names", () => {
    const overlay = overlayFromTextHit(
      1,
      hit({ id: "c", text: "code", fontName: "CourierNew" }),
    );
    expect(overlay.fontFamily).toBe("courier");
  });
});
