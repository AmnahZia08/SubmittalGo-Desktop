"use client";

import { useEffect, useState, type ReactNode, type RefObject } from "react";

/** A4 portrait ratio (height / width). */
export const PAGE_ASPECT = 297 / 210;

export function usePreviewPageWidth(
  probeRef: RefObject<HTMLElement | null>,
  options?: { lockRef?: RefObject<boolean>; quantize?: number },
) {
  const [pageWidth, setPageWidth] = useState(320);

  useEffect(() => {
    const el = probeRef.current;
    if (!el) return;

    let raf = 0;
    let debounceTimer = 0;
    const quantize = options?.quantize ?? 0;

    const applyWidth = () => {
      if (options?.lockRef?.current) return;
      const styles = getComputedStyle(el);
      const pad = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
      const raw = el.clientWidth - pad;
      if (raw <= 0) return;
      const inset = Math.max(160, Math.floor(raw) - 2);
      const next = quantize > 0 ? Math.max(160, Math.floor(inset / quantize) * quantize) : inset;
      setPageWidth((prev) => (prev === next ? prev : next));
    };

    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        window.clearTimeout(debounceTimer);
        debounceTimer = window.setTimeout(applyWidth, 80);
      });
    };
    update();

    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(debounceTimer);
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [options?.lockRef, options?.quantize, probeRef]);

  return pageWidth;
}

export function PreviewFrame({
  title,
  subtitle,
  widthProbeRef,
  pagesHostRef,
  children,
}: {
  title: string;
  subtitle: string;
  widthProbeRef: RefObject<HTMLDivElement | null>;
  pagesHostRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  return (
    <div className="relative h-full min-h-0 min-w-0">
      <aside className="sg-panel absolute inset-0 flex flex-col overflow-hidden !p-0">
        <div className="shrink-0 border-b border-[var(--sg-hairline)] px-4 py-3">
          <div className="sg-section-title">{title}</div>
          <p className="mt-1 text-xs text-[var(--sg-muted)]">{subtitle}</p>
        </div>
        <div
          ref={widthProbeRef}
          className="pointer-events-none h-px w-full shrink-0 overflow-y-scroll px-4 [scrollbar-gutter:stable]"
          aria-hidden
        />
        <div
          ref={pagesHostRef}
          className="sg-preview-well min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-scroll p-4 [scrollbar-gutter:stable]"
        >
          {children}
        </div>
      </aside>
    </div>
  );
}
