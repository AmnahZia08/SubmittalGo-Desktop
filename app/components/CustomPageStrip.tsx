"use client";

import { useEffect, useRef, useState } from "react";
import { EditIcon, EyeIcon, MoveIcon, TrashIcon } from "./ActionIcons";
import { PagePreviewModal } from "./PagePreviewModal";
import { PdfThumb, pdfThumbPlaceholderHeight } from "./PdfThumb";
import { DragHandleButton, SortableList } from "./SortableList";
import { VisibleOnScroll } from "./VisibleOnScroll";

export type CustomPageStripNode = {
  id: string;
  file: File;
  pageNumber: number;
  sourceName: string;
};

type Props<T extends CustomPageStripNode> = {
  nodes: T[];
  editingNodeId: string | null;
  canInsert: boolean;
  onReorder: (next: T[]) => void;
  onEdit: (node: T) => void;
  onRemove: (index: number) => void;
  onInsertAfter: (index: number) => void;
  onSelect?: (node: T) => void;
};

const INSERT_WIDTH = 36;
const CARD_PAD = 16;
const MIN_PAGE_WIDTH = 110;
const THUMB_ACTION =
  "sg-icon-action !h-7 !w-7 rounded-full !bg-white !text-[var(--sg-ink)] shadow-sm hover:!bg-[var(--sg-wash)]";
const THUMB_ACTION_DANGER =
  "sg-icon-action sg-icon-action-danger !h-7 !w-7 rounded-full !bg-white shadow-sm hover:!bg-[var(--sg-warn-soft)] hover:!text-[var(--sg-warn)]";

function InsertControl({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex w-9 shrink-0 items-center justify-center">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="sg-btn sg-btn-secondary sg-btn-icon inline-flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full leading-none"
        aria-label="Insert document here"
        title="Insert document here"
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
          <path
            d="M6 1.5v9M1.5 6h9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}

export function CustomPageStrip<T extends CustomPageStripNode>({
  nodes,
  editingNodeId,
  canInsert,
  onReorder,
  onEdit,
  onRemove,
  onInsertAfter,
  onSelect,
}: Props<T>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [hostWidth, setHostWidth] = useState(600);
  const [previewNode, setPreviewNode] = useState<T | null>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => setHostWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (nodes.length === 0) {
    return <div className="sg-empty">Attach a template submittal to see page thumbnails.</div>;
  }

  const cols = hostWidth >= 540 ? 3 : hostWidth >= 360 ? 2 : 1;
  const pageWidth = Math.max(
    MIN_PAGE_WIDTH,
    Math.floor(hostWidth / Math.max(cols, 1)) - INSERT_WIDTH - CARD_PAD,
  );

  return (
    <div ref={hostRef} className="@container">
      {nodes.length > 1 ? (
        <p className="mb-2 text-xs text-[var(--sg-muted)]">Use the drag handle to change a page’s position.</p>
      ) : null}
      <SortableList
        items={nodes}
        getId={(node) => node.id}
        getAriaLabel={(node, index) => `${node.sourceName || "Page"} ${index + 1}`}
        onReorder={onReorder}
        className="mt-2 grid grid-cols-1 @min-[360px]:grid-cols-2 @min-[540px]:grid-cols-3"
        itemClassName="min-w-0"
      >
        {(node, { index, isOver, canSort }) => (
          <div className="min-w-0">
            <div className="flex items-center">
              <div
                className="group/thumb relative min-w-0 flex-1 cursor-pointer"
                onClick={(event) => {
                  if (event.target instanceof Element && event.target.closest("button")) return;
                  onSelect?.(node);
                }}
              >
                <VisibleOnScroll
                  keepMountedOnceVisible
                  hideDelayMs={800}
                  placeholder={
                    <div
                      className="w-full animate-pulse rounded-[1rem] bg-[var(--sg-accent-soft)]"
                      style={{ height: pdfThumbPlaceholderHeight(pageWidth) + 28 }}
                    />
                  }
                >
                  <PdfThumb
                    file={node.file}
                    pageNumber={node.pageNumber}
                    width={pageWidth}
                    showPageLabel
                    className={`w-full rounded-[1rem] border bg-white p-2 shadow-sm ${
                      isOver ? "border-[var(--sg-accent)]" : "border-[var(--sg-line)]"
                    }`}
                  />
                </VisibleOnScroll>
                <div className="pointer-events-none absolute inset-0 rounded-[1rem] bg-[color-mix(in_oklab,var(--sg-ink)_0%,transparent)] transition-colors group-hover/thumb:bg-[color-mix(in_oklab,var(--sg-ink)_8%,transparent)]" />
                <div className="absolute left-2 top-2 z-10 hidden items-center gap-1 group-hover/thumb:flex">
                  <DragHandleButton
                    disabled={!canSort}
                    icon={<MoveIcon />}
                    label={`Drag page ${index + 1} to reorder`}
                    className={`${THUMB_ACTION} cursor-grab touch-none active:cursor-grabbing disabled:cursor-default`}
                  />
                  <button
                    type="button"
                    onClick={() => setPreviewNode(node)}
                    className={THUMB_ACTION}
                    aria-label={`View page ${index + 1}`}
                    title="View page"
                  >
                    <EyeIcon />
                  </button>
                </div>
                <div className="absolute right-2 top-2 hidden gap-1 group-hover/thumb:flex">
                  <button
                    type="button"
                    disabled={editingNodeId === node.id}
                    onClick={() => onEdit(node)}
                    className={THUMB_ACTION}
                    aria-label={`Edit page ${index + 1}`}
                    title="Edit"
                  >
                    <EditIcon />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(index)}
                    className={THUMB_ACTION_DANGER}
                    aria-label={`Remove page ${index + 1}`}
                    title="Remove page"
                  >
                    <TrashIcon />
                  </button>
                </div>
              </div>
              <InsertControl disabled={!canInsert} onClick={() => onInsertAfter(index)} />
            </div>
            <div className="mt-2 truncate pr-9 text-[11px] text-[var(--sg-muted)]">
              {node.sourceName}
            </div>
          </div>
        )}
      </SortableList>
      {previewNode ? (
        <PagePreviewModal
          file={previewNode.file}
          pageNumber={previewNode.pageNumber}
          onClose={() => setPreviewNode(null)}
        />
      ) : null}
    </div>
  );
}
