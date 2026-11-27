import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdfFile } from "../helpers/pdfFixtures";

const docFilesSeen: { data: Uint8Array }[] = [];
const onLoadErrorHandlers: Array<(() => void) | undefined> = [];

vi.mock("@/app/components/ReactPdf", () => ({
  ensurePdfWorker: vi.fn(async () => undefined),
  ReactPdfDocument: (props: {
    file: { data: Uint8Array };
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

describe("PdfThumb", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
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

  it("recovers from onLoadError by minting a fresh docFile slice from master", async () => {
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
    expect(after.data).not.toBe(before.data);
    expect(after.data.byteLength).toBe(before.data.byteLength);
    expect(host.textContent).not.toContain("Preview unavailable");
  });
});
