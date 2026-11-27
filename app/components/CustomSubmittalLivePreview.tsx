"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { PagePreviewModal } from "./PagePreviewModal";
import { PdfThumb, pdfThumbPlaceholderHeight } from "./PdfThumb";
import { PreviewPageActions } from "./PreviewPageActions";
import { PreviewErrorBoundary } from "./PreviewErrorBoundary";
import { PreviewFrame, usePreviewPageWidth } from "./PreviewFrame";
import { ensurePdfWorker } from "./ReactPdf";
import { VisibleOnScroll } from "./VisibleOnScroll";

export type CustomPreviewNode = {
  id: string;
  file: File;
  pageNumber: number;
  sourceName: string;
};

export type CustomSubmittalLivePreviewHandle = {
  scrollToNode: (nodeId: string) => void;
};

type CustomSubmittalLivePreviewProps = {
  nodes: CustomPreviewNode[];
  /** Bump when node file bytes change. */
  revisionKey?: string;
  onEditNode: (node: CustomPreviewNode) => void;
  onRemoveNode?: (node: CustomPreviewNode) => void;
};

/**
 * Live preview of the custom page sequence.
 * Renders each source page directly (no merged PDF) and only mounts pages near the viewport.
 */
export const CustomSubmittalLivePreview = forwardRef<
  CustomSubmittalLivePreviewHandle,
  CustomSubmittalLivePreviewProps
>(function CustomSubmittalLivePreview(
  { nodes, revisionKey = "", onEditNode, onRemoveNode },
  ref,
) {
  const pagesHostRef = useRef<HTMLDivElement | null>(null);
  const pendingNodeRef = useRef<string | null>(null);
  const widthProbeRef = useRef<HTMLDivElement | null>(null);
  const [previewNode, setPreviewNode] = useState<CustomPreviewNode | null>(null);
  const pageWidth = usePreviewPageWidth(widthProbeRef);

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  const scrollToNode = useCallback((nodeId: string) => {
    pendingNodeRef.current = nodeId;

    const attempt = (left: number) => {
      const host = pagesHostRef.current;
      if (!host) return;
      const el = host.querySelector(`[data-preview-node="${CSS.escape(nodeId)}"]`);
      if (!(el instanceof HTMLElement) || el.offsetHeight < 40) {
        if (left > 0) requestAnimationFrame(() => attempt(left - 1));
        return;
      }
      const top = Math.max(
        0,
        el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop,
      );
      host.scrollTop = top;
      if (left > 0) requestAnimationFrame(() => attempt(left - 1));
      else pendingNodeRef.current = null;
    };

    attempt(20);
  }, []);

  useEffect(() => {
    if (!pendingNodeRef.current) return;
    scrollToNode(pendingNodeRef.current);
  }, [nodes, revisionKey, scrollToNode]);

  useImperativeHandle(ref, () => ({ scrollToNode }), [scrollToNode]);

  const pageHeight = pdfThumbPlaceholderHeight(pageWidth, "page");
  const pagePlaceholder = (
    <div
      className="w-full animate-pulse rounded-lg bg-[var(--sg-accent-soft)]"
      style={{ height: pageHeight }}
    />
  );

  return (
    <PreviewErrorBoundary>
      <PreviewFrame
        title="Live preview"
        subtitle="Updates as you insert, remove, or edit pages."
        widthProbeRef={widthProbeRef}
        pagesHostRef={pagesHostRef}
      >
        {nodes.length === 0 ? (
          <div className="sg-empty text-xs">Upload a template to preview pages.</div>
        ) : null}

        {nodes.map((node, index) => (
          <div
            key={node.id}
            data-preview-page={index + 1}
            data-preview-node={node.id}
            className="mb-3 w-full last:mb-0"
          >
            <div className="group relative w-full overflow-hidden rounded-[0.9rem] border border-[var(--sg-line)] bg-white shadow-sm">
              <VisibleOnScroll
                rootRef={pagesHostRef}
                // Long enough that drag-reorder IntersectionObserver flickers
                // do not tear down pdf.js canvases (black thumbs for seconds).
                hideDelayMs={1200}
                placeholder={pagePlaceholder}
                className="flex w-full items-center justify-center"
              >
                <PdfThumb
                  file={node.file}
                  pageNumber={node.pageNumber}
                  width={pageWidth}
                  fit="page"
                  className="block w-full"
                />
              </VisibleOnScroll>
              <PreviewPageActions
                pageLabel={`page ${index + 1}`}
                onView={() => setPreviewNode(node)}
                onEdit={() => onEditNode(node)}
                onRemove={onRemoveNode ? () => onRemoveNode(node) : undefined}
              />
              <div className="truncate px-1 py-1 text-center text-[10px] text-[var(--sg-muted)]">
                Page {index + 1}
                {node.sourceName ? ` · ${node.sourceName}` : ""}
              </div>
            </div>
          </div>
        ))}
      </PreviewFrame>
      {previewNode ? (
        <PagePreviewModal
          file={previewNode.file}
          pageNumber={previewNode.pageNumber}
          onClose={() => setPreviewNode(null)}
        />
      ) : null}
    </PreviewErrorBoundary>
  );
});
