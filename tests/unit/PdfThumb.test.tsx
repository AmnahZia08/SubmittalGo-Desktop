import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdfFile } from "../helpers/pdfFixtures";

const renderCalls: Array<{ blob: Blob; page: number; width: number }> = [];
const released: Blob[] = [];
let failNext = 0;

vi.mock("@/app/lib/pdf/pdfPageImages", () => ({
  getPdfPageImage: vi.fn(async (blob: Blob, page: number, width: number) => {
    renderCalls.push({ blob, page, width });
    if (failNext > 0) {
      failNext -= 1;
      throw new Error("render failed");
    }
    return { url: `blob:page-${page}-${width}`, aspect: 612 / 792 };
  }),
  retainPdfDocument: vi.fn((blob: Blob) => () => released.push(blob)),
}));

vi.mock("@/app/components/ReactPdf", () => ({
  ensurePdfWorker: vi.fn(async () => undefined),
}));

import { PdfThumb } from "@/app/components/PdfThumb";

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

describe("PdfThumb", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    renderCalls.length = 0;
    released.length = 0;
    failNext = 0;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("shows the page as a plain image (no canvas kept alive)", async () => {
    const file = await makePdfFile(2, "thumb.pdf");
    await act(async () => {
      root.render(<PdfThumb file={file} pageNumber={2} width={120} />);
    });
    await flush();
    const img = host.querySelector("img");
    expect(img?.getAttribute("src")).toBe("blob:page-2-120");
    expect(host.querySelector("canvas")).toBeNull();
  });

  it("keeps the image and does not re-render on parent re-renders (drag reorder)", async () => {
    const file = await makePdfFile(1, "stable.pdf");
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await flush();
    const before = renderCalls.length;
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        root.render(<PdfThumb file={file} width={80} className={i % 2 ? "a" : "b"} />);
      });
    }
    await flush();
    expect(renderCalls.length).toBe(before);
    expect(host.textContent).not.toContain("Preview unavailable");
    expect(host.querySelector("img")).toBeTruthy();
  });

  it("reuses the first file's render when a new File has identical bytes", async () => {
    const file = await makePdfFile(1, "same.pdf");
    const copy = new File([await file.arrayBuffer()], "same.pdf", { type: "application/pdf" });
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await flush();
    await act(async () => {
      root.render(<PdfThumb file={copy} width={80} />);
    });
    await flush();
    expect(renderCalls.every((c) => c.blob === file)).toBe(true);
  });

  it("renders the new file when the bytes actually change", async () => {
    const file = await makePdfFile(1, "a.pdf", { label: "A" });
    const edited = await makePdfFile(1, "a.pdf", { label: "Edited" });
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await flush();
    await act(async () => {
      root.render(<PdfThumb file={edited} width={80} />);
    });
    await flush();
    expect(renderCalls[renderCalls.length - 1]?.blob).toBe(edited);
  });

  it("retries once, then shows Preview unavailable", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      failNext = 1;
      const file = await makePdfFile(1, "retry.pdf");
      await act(async () => {
        root.render(<PdfThumb file={file} width={80} />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      await flush();
      expect(host.querySelector("img")).toBeTruthy();

      failNext = 2;
      const other = await makePdfFile(2, "bad.pdf");
      await act(async () => {
        root.render(<PdfThumb file={other} width={80} />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      await flush();
      expect(host.textContent).toContain("Preview unavailable");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sizes page-fit images from the page aspect (editor hit-testing)", async () => {
    const file = await makePdfFile(1, "page.pdf");
    await act(async () => {
      root.render(<PdfThumb file={file} width={520} fit="page" />);
    });
    await flush();
    const img = host.querySelector("img") as HTMLImageElement;
    expect(img.style.width).toBe("520px");
    expect(img.style.height).toBe(`${Math.round(520 / (612 / 792))}px`);
  });
});
