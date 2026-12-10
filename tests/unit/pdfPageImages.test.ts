import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdfFile } from "../helpers/pdfFixtures";

const opened: unknown[] = [];
const destroyed: unknown[] = [];
let inFlight = 0;
let maxInFlight = 0;

vi.mock("@/app/lib/pdf/pdfWorker", () => ({
  ensurePdfJsWorker: vi.fn(async () => undefined),
  ensurePdfWorker: vi.fn(async () => undefined),
}));

vi.mock("react-pdf", () => ({
  pdfjs: {
    getDocument: vi.fn(() => {
      const doc = {
        numPages: 40,
        getPage: async () => ({
          getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
          render: () => ({
            promise: (async () => {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              await new Promise((r) => setTimeout(r, 5));
              inFlight -= 1;
            })(),
          }),
          cleanup: () => undefined,
        }),
        destroy: async () => {
          destroyed.push(doc);
        },
      };
      opened.push(doc);
      return { promise: Promise.resolve(doc) };
    }),
  },
}));

import {
  getPdfPageCountShared,
  getPdfPageImage,
  resetPdfPageImagesForTests,
  retainPdfDocument,
} from "@/app/lib/pdf/pdfPageImages";

describe("pdfPageImages", () => {
  const canvases: HTMLCanvasElement[] = [];

  beforeEach(() => {
    opened.length = 0;
    destroyed.length = 0;
    inFlight = 0;
    maxInFlight = 0;
    canvases.length = 0;
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = realCreate(tag);
      if (tag === "canvas") {
        const canvas = el as HTMLCanvasElement;
        canvas.getContext = (() => ({ fillRect: () => undefined, fillStyle: "" })) as never;
        canvas.toBlob = ((cb: BlobCallback) => cb(new Blob(["png"], { type: "image/png" }))) as never;
        canvases.push(canvas);
      }
      return el;
    }) as typeof document.createElement);
    vi.stubGlobal(
      "URL",
      Object.assign(globalThis.URL, {
        createObjectURL: vi.fn(() => `blob:${Math.random()}`),
        revokeObjectURL: vi.fn(),
      }),
    );
  });

  afterEach(() => {
    resetPdfPageImagesForTests();
  });

  it("opens one pdf.js document per file no matter how many pages are shown", async () => {
    const file = await makePdfFile(1, "template.pdf");
    const images = await Promise.all(
      Array.from({ length: 40 }, (_, i) => getPdfPageImage(file, i + 1, 200)),
    );
    expect(opened).toHaveLength(1);
    expect(new Set(images.map((i) => i.url)).size).toBe(40);
    expect(images[0]!.aspect).toBeCloseTo(612 / 792);
    expect(await getPdfPageCountShared(file)).toBe(40);
    expect(opened).toHaveLength(1);
  });

  it("draws at most two pages at a time and releases every canvas", async () => {
    const file = await makePdfFile(1, "many.pdf");
    await Promise.all(Array.from({ length: 12 }, (_, i) => getPdfPageImage(file, i + 1, 150)));
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(canvases.length).toBe(12);
    expect(canvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });

  it("caches images per page and size; concurrent requests share one render", async () => {
    const file = await makePdfFile(1, "cache.pdf");
    const [a, b] = await Promise.all([getPdfPageImage(file, 1, 100), getPdfPageImage(file, 1, 100)]);
    expect(a).toBe(b);
    expect(canvases.length).toBe(1);
    await getPdfPageImage(file, 1, 300);
    expect(canvases.length).toBe(2);
  });

  it("frees the document a while after the last thumbnail lets go", async () => {
    vi.useFakeTimers();
    try {
      const file = await makePdfFile(1, "free.pdf");
      const release = retainPdfDocument(file);
      await vi.advanceTimersByTimeAsync(0);
      release();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(destroyed).toHaveLength(0);
      // Re-acquired in time (e.g. React StrictMode remount): stays alive.
      const again = retainPdfDocument(file);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(destroyed).toHaveLength(0);
      again();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(destroyed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
