"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

type Props = {
  placeholder: ReactNode;
  children: ReactNode;
  className?: string;
  /** Extra space around the root before a card mounts. */
  rootMargin?: string;
  rootRef?: RefObject<Element | null>;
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
}: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = rootRef?.current ?? null;
    const marginPx = parseMarginPx(rootMargin);
    setVisible(isNearView(el, root, marginPx));

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry) setVisible(entry.isIntersecting);
      },
      { root, rootMargin, threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin, rootRef]);

  return (
    <div ref={ref} className={className}>
      {visible ? children : placeholder}
    </div>
  );
}
