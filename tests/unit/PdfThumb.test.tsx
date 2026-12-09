import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdfFile } from "../helpers/pdfFixtures";

type DocFile = { url?: string; data?: Uint8Array };
const docFilesSeen: DocFile[] = [];
const onLoadErrorHandlers: Array<(() => void) | undefined> = [];

vi.mock("@/app/components/ReactPdf", () => ({
  ensurePdfWorker: vi.fn(async () => undefined),
  ReactPdfDocument: (props: {
    file: DocFile;
    children?: React.ReactNode;
    onLoadError?: () => void;
    loading?: React.ReactNode;
    error?: React.ReactNode;
  }) => {
    docFilesSeen.push(props.file);
    onLoadErrorHandlers.push(props.onLoadError);
    return <div data-testid="pdf-doc">{props.children}</div>;
  },
  ReactPdfPage: (props: { pageNumber: number }) => (
    <div data-testid="pdf-page" data-page={String(props.pageNumber)} />
  ),
}));

import { PdfThumb } from "@/app/components/PdfThumb";
import { resetPdfDocumentParamsForTests } from "@/app/components/pdfDocumentSource";

let urlCounter = 0;

describe("PdfThumb", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    resetPdfDocumentParamsForTests();
    vi.stubGlobal(
      "URL",
      Object.assign(globalThis.URL, {
        createObjectURL: vi.fn(() => `blob:mock-${++urlCounter}`),
        revokeObjectURL: vi.fn(),
      }),
    );
    docFilesSeen.length = 0;
    onLoadErrorHandlers.length = 0;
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

  it("loads a PDF and keeps a stable Document file prop across same-File re-renders", async () => {
    const file = await makePdfFile(2, "thumb.pdf");

    await act(async () => {
      root.render(<PdfThumb file={file} pageNumber={1} width={120} />);
    });
    // Allow getPdfBytes → setSource
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[data-testid="pdf-doc"]')).toBeTruthy();
    expect(host.textContent).not.toContain("Preview unavailable");
    const firstDocFile = docFilesSeen[docFilesSeen.length - 1];
    expect(firstDocFile).toBeTruthy();
    const afterLoadCount = docFilesSeen.length;

    // Simulate Custom reorder parent re-render with the same File instance.
    await act(async () => {
      root.render(<PdfThumb file={file} pageNumber={2} width={120} showPageLabel />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Page 2");
    expect(host.textContent).not.toContain("Preview unavailable");
    // No new Document file object minted for the same File (stable reference).
    const latest = docFilesSeen[docFilesSeen.length - 1];
    expect(latest).toBe(firstDocFile);
    // At most one extra render pass may re-pass the same object; never a new wrapper.
    for (let i = afterLoadCount; i < docFilesSeen.length; i++) {
      expect(docFilesSeen[i]).toBe(firstDocFile);
    }
  });

  it("does not blank to Preview unavailable when parent re-renders during reorder", async () => {
    const file = await makePdfFile(1, "stable.pdf");
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="pdf-doc"]')).toBeTruthy();

    for (let i = 0; i < 5; i++) {
      await act(async () => {
        root.render(
          <PdfThumb
            file={file}
            width={80}
            className={i % 2 === 0 ? "border-a" : "border-b"}
          />,
        );
      });
    }
    expect(host.textContent).not.toContain("Preview unavailable");
    expect(host.querySelector('[data-testid="pdf-doc"]')).toBeTruthy();
  });

  it("gives pdf.js a reloadable blob URL, never a buffer it can detach", async () => {
    const file = await makePdfFile(1, "url.pdf");
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const docFile = docFilesSeen[docFilesSeen.length - 1]!;
    expect(docFile.url).toMatch(/^blob:mock-/);
    expect(docFile.data).toBeUndefined();
  });

  it("shares one blob URL between thumbnails of the same file (Custom pages)", async () => {
    const file = await makePdfFile(3, "template.pdf");
    await act(async () => {
      root.render(
        <>
          <PdfThumb file={file} pageNumber={1} width={80} />
          <PdfThumb file={file} pageNumber={2} width={80} />
        </>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const urls = new Set(docFilesSeen.map((d) => d.url));
    expect(urls.size).toBe(1);
  });

  it("recovers from onLoadError by retrying with a fresh param object", async () => {
    const file = await makePdfFile(1, "recover.pdf");
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const before = docFilesSeen[docFilesSeen.length - 1]!;
    const handler = onLoadErrorHandlers[onLoadErrorHandlers.length - 1];
    expect(handler).toBeTypeOf("function");

    await act(async () => {
      handler?.();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const after = docFilesSeen[docFilesSeen.length - 1]!;
    expect(after).not.toBe(before);
    expect(after.url?.startsWith(before.url!)).toBe(true);
    expect(host.textContent).not.toContain("Preview unavailable");
  });

  it("does not reload when given a different File with identical bytes", async () => {
    const file = await makePdfFile(1, "same.pdf");
    const copy = new File([await file.arrayBuffer()], "same.pdf", { type: "application/pdf" });

    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const firstDocFile = docFilesSeen[docFilesSeen.length - 1];
    expect(firstDocFile).toBeTruthy();

    await act(async () => {
      root.render(<PdfThumb file={copy} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Same bytes → same Document file prop (no "equal to previous one" reload).
    expect(docFilesSeen[docFilesSeen.length - 1]).toBe(firstDocFile);
  });

  it("reloads when the bytes actually change", async () => {
    const file = await makePdfFile(1, "a.pdf", { label: "A" });
    const edited = await makePdfFile(1, "a.pdf", { label: "Edited" });
    await act(async () => {
      root.render(<PdfThumb file={file} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const firstDocFile = docFilesSeen[docFilesSeen.length - 1];
    await act(async () => {
      root.render(<PdfThumb file={edited} width={80} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(docFilesSeen[docFilesSeen.length - 1]).not.toBe(firstDocFile);
  });
});
