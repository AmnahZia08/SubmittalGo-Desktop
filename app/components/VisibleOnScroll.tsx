"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

type Props = {
  placeholder: ReactNode;
  children: ReactNode;
  className?: string;
  /** Extra space around the root before a card mounts. */
  rootMargin?: string;
  rootRef?: RefObject<Element | null>;
  /**
   * Delay before unmounting after the element leaves view.
   * Prevents brief IntersectionObserver flickers (e.g. during drag-reorder)
   * from tearing down expensive PDF thumbs.
   */
  hideDelayMs?: number;
  /**
   * Once the element has been visible, keep children mounted even if it
   * scrolls away. Prefer for small grids (custom page strip).
   */
  keepMountedOnceVisible?: boolean;
};

function isNearView(el: Element, root: Element | null, marginPx: number) {
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const bounds = root
    ? root.getBoundingClientRect()
    : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
  return (
    rect.bottom > bounds.top - marginPx &&
    rect.top < bounds.bottom + marginPx &&
    rect.right > bounds.left - marginPx &&
    rect.left < bounds.right + marginPx
  );
}

function parseMarginPx(rootMargin: string) {
  const first = rootMargin.trim().split(/\s+/)[0] ?? "0";
  const value = Number.parseFloat(first);
  return Number.isFinite(value) ? value : 280;
}

/**
 * Mounts children only while near the viewport (or `rootRef`).
 * Keeps placeholder size so large lists do not jump when pages recycle.
 */
export function VisibleOnScroll({
  placeholder,
  children,
  className,
  rootMargin = "280px 0px",
  rootRef,
  hideDelayMs = 400,
  keepMountedOnceVisible = false,
}: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [visible, setVisible] = useState(true);
  const seenVisibleRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = rootRef?.current ?? null;
    const marginPx = parseMarginPx(rootMargin);

    const clearHideTimer = () => {
      if (hideTimerRef.current != null) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const show = () => {
      clearHideTimer();
      seenVisibleRef.current = true;
      setVisible(true);
    };

    const hide = () => {
      if (keepMountedOnceVisible && seenVisibleRef.current) return;
      clearHideTimer();
      if (hideDelayMs <= 0) {
        setVisible(false);
        return;
      }
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = null;
        setVisible(false);
      }, hideDelayMs);
    };

    if (isNearView(el, root, marginPx)) show();
    else hide();

    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting) show();
        else hide();
      },
      { root, rootMargin, threshold: 0 },
    );
    io.observe(el);
    return () => {
      clearHideTimer();
      io.disconnect();
    };
  }, [rootMargin, rootRef, hideDelayMs, keepMountedOnceVisible]);

  return (
    <div ref={ref} className={className}>
      {visible ? children : placeholder}
    </div>
  );
}
