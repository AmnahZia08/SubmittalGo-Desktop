"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { moveItem } from "../lib/reorder";
import { MoveVerticalIcon } from "./ActionIcons";

const DRAG_HANDLE_SELECTOR = "[data-drag-handle]";
const DRAG_THRESHOLD_PX = 8;
const AUTO_SCROLL_EDGE_PX = 64;
const AUTO_SCROLL_MAX_PX = 18;
const AUTO_SCROLL_SLACK_PX = 80;

function canOverflowScroll(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

function findScrollParents(el: HTMLElement): Array<HTMLElement | Window> {
  const found: Array<HTMLElement | Window> = [];
  let node: HTMLElement | null = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if (canOverflowScroll(style.overflowY) || canOverflowScroll(style.overflowX)) found.push(node);
    node = node.parentElement;
  }
  found.push(window);
  return found;
}

function edgeScrollDelta(distanceFromStart: number, size: number): number {
  if (size <= 0) return 0;
  if (distanceFromStart < AUTO_SCROLL_EDGE_PX) {
    const t = Math.min(1, (AUTO_SCROLL_EDGE_PX - distanceFromStart) / AUTO_SCROLL_EDGE_PX);
    return -AUTO_SCROLL_MAX_PX * t * t;
  }
  const distanceFromEnd = size - distanceFromStart;
  if (distanceFromEnd < AUTO_SCROLL_EDGE_PX) {
    const t = Math.min(1, (AUTO_SCROLL_EDGE_PX - distanceFromEnd) / AUTO_SCROLL_EDGE_PX);
    return AUTO_SCROLL_MAX_PX * t * t;
  }
  return 0;
}

function scrollOne(scroller: HTMLElement | Window, clientX: number, clientY: number): boolean {
  if (!(scroller instanceof HTMLElement)) {
    const dx = edgeScrollDelta(clientX, window.innerWidth);
    const dy = edgeScrollDelta(clientY, window.innerHeight);
    if (!dx && !dy) return false;
    const x = window.scrollX;
    const y = window.scrollY;
    window.scrollBy(dx, dy);
    return window.scrollX !== x || window.scrollY !== y;
  }

  const rect = scroller.getBoundingClientRect();
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, window.innerWidth);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return false;
  const inX = clientX >= left - AUTO_SCROLL_SLACK_PX && clientX <= right + AUTO_SCROLL_SLACK_PX;
  const inY = clientY >= top - AUTO_SCROLL_SLACK_PX && clientY <= bottom + AUTO_SCROLL_SLACK_PX;
  const dx = inY ? edgeScrollDelta(clientX - left, width) : 0;
  const dy = inX ? edgeScrollDelta(clientY - top, height) : 0;
  if (!dx && !dy) return false;
  const prevLeft = scroller.scrollLeft;
  const prevTop = scroller.scrollTop;
  scroller.scrollLeft += dx;
  scroller.scrollTop += dy;
  return scroller.scrollLeft !== prevLeft || scroller.scrollTop !== prevTop;
}

function applyAutoScroll(scrollers: Array<HTMLElement | Window>, clientX: number, clientY: number): boolean {
  let moved = false;
  for (const scroller of scrollers) {
    if (scrollOne(scroller, clientX, clientY)) moved = true;
  }
  return moved;
}

export type SortableItemState = {
  index: number;
  isDragging: boolean;
  isOver: boolean;
  canSort: boolean;
};

type SortableListProps<T> = {
  items: T[];
  getId: (item: T) => string;
  onReorder: (next: T[]) => void;
  disabled?: boolean;
  className?: string;
  itemClassName?: string | ((item: T, state: SortableItemState) => string);
  getAriaLabel?: (item: T, index: number) => string;
  children: (item: T, state: SortableItemState) => ReactNode;
};

type DragHandleButtonProps = {
  label: string;
  disabled?: boolean;
  className?: string;
  icon?: ReactNode;
};

/** Dedicated control that starts a SortableList drag. The rest of the row is not draggable. */
export function DragHandleButton({
  label,
  disabled = false,
  className,
  icon,
}: DragHandleButtonProps) {
  return (
    <button
      type="button"
      data-drag-handle
      disabled={disabled}
      aria-label={label}
      title="Drag to reorder"
      className={
        className ??
        "sg-icon-action shrink-0 cursor-grab touch-none active:cursor-grabbing disabled:cursor-default"
      }
    >
      {icon ?? <MoveVerticalIcon />}
    </button>
  );
}

/**
 * Pointer-based drag-to-reorder list.
 * Drag starts only from a `[data-drag-handle]` control (see DragHandleButton).
 * Dropping on another item inserts the dragged item immediately after it.
 */
export function SortableList<T>({
  items,
  getId,
  onReorder,
  disabled = false,
  className,
  itemClassName,
  getAriaLabel,
  children,
}: SortableListProps<T>) {
  const originRef = useRef<{
    pointerId: number;
    index: number;
    id: string;
    x: number;
    y: number;
    started: boolean;
  } | null>(null);
  const overIdRef = useRef<string | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const scrollParentsRef = useRef<Array<HTMLElement | Window>>([]);
  const rafRef = useRef(0);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const canSort = !disabled && items.length > 1;

  function stopAutoScroll() {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    pointerPosRef.current = null;
    scrollParentsRef.current = [];
  }

  function stepAutoScroll() {
    rafRef.current = requestAnimationFrame(stepAutoScroll);
    const origin = originRef.current;
    const pos = pointerPosRef.current;
    const scrollers = scrollParentsRef.current;
    if (!origin?.started || !pos || scrollers.length === 0) return;
    applyAutoScroll(scrollers, pos.x, pos.y);
    const nextOver = idUnderPointer(pos.x, pos.y, origin.id);
    if (nextOver !== overIdRef.current) {
      overIdRef.current = nextOver;
      setOverId(nextOver);
    }
  }

  function startAutoScroll(from: HTMLElement, x: number, y: number) {
    pointerPosRef.current = { x, y };
    scrollParentsRef.current = findScrollParents(from);
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(stepAutoScroll);
    }
  }

  function resetDrag() {
    stopAutoScroll();
    originRef.current = null;
    overIdRef.current = null;
    setDraggingId(null);
    setOverId(null);
  }

  useEffect(() => () => stopAutoScroll(), []);

  function idUnderPointer(clientX: number, clientY: number, ignoreId: string): string | null {
    for (const node of document.elementsFromPoint(clientX, clientY)) {
      const item = node instanceof Element ? node.closest("[data-sortable-id]") : null;
      if (!(item instanceof HTMLElement)) continue;
      const id = item.dataset.sortableId;
      if (id && id !== ignoreId) return id;
    }
    return null;
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>, index: number, id: string) {
    if (!canSort || event.button !== 0) return;
    if (!(event.target instanceof Element) || !event.target.closest(DRAG_HANDLE_SELECTOR)) return;
    originRef.current = {
      pointerId: event.pointerId,
      index,
      id,
      x: event.clientX,
      y: event.clientY,
      started: false,
    };
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const origin = originRef.current;
    if (!origin || origin.pointerId !== event.pointerId) return;

    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (!origin.started) {
      if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) return;
      origin.started = true;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Capture is optional; drop targeting and auto-scroll still work without it.
      }
      setDraggingId(origin.id);
      startAutoScroll(event.currentTarget, event.clientX, event.clientY);
    } else {
      pointerPosRef.current = { x: event.clientX, y: event.clientY };
    }

    event.preventDefault();
    const nextOver = idUnderPointer(event.clientX, event.clientY, origin.id);
    if (nextOver !== overIdRef.current) {
      overIdRef.current = nextOver;
      setOverId(nextOver);
    }
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const origin = originRef.current;
    if (!origin || origin.pointerId !== event.pointerId) return;

    const targetId = overIdRef.current;
    const fromIndex = origin.index;
    const started = origin.started;
    if (origin.started) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released or never captured.
      }
    }
    resetDrag();
    if (!started || !targetId) return;

    const toIndex = items.findIndex((item) => getId(item) === targetId);
    if (toIndex < 0 || toIndex === fromIndex) return;
    onReorder(moveItem(items, fromIndex, toIndex));
  }

  return (
    <div className={className} role="list">
      {items.map((item, index) => {
        const id = getId(item);
        const state: SortableItemState = {
          index,
          isDragging: draggingId === id,
          isOver: overId === id && draggingId !== id,
          canSort,
        };
        const extra =
          typeof itemClassName === "function" ? itemClassName(item, state) : (itemClassName ?? "");

        return (
          <div
            key={id}
            role="listitem"
            aria-label={getAriaLabel?.(item, index)}
            data-sortable-id={id}
            onPointerDown={(event) => handlePointerDown(event, index, id)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={resetDrag}
            className={[state.isDragging ? "touch-none opacity-50" : "", extra]
              .filter(Boolean)
              .join(" ")}
          >
            {children(item, state)}
          </div>
        );
      })}
    </div>
  );
}
