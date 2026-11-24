"use client";

type RowInsertRuleProps = {
  onAdd: () => void;
  label: string;
};

/**
 * Overlay on a row's bottom border. Visible when the parent `group/row` is
 * hovered; the 1px edge becomes an accent rule with a circular +.
 */
export function RowInsertRule({ onAdd, label }: RowInsertRuleProps) {
  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={label}
      title={label}
      className="group/insert absolute inset-x-0 bottom-0 z-10 flex h-6 items-end border-0 bg-transparent p-0"
    >
      <span
        className="h-px w-full bg-transparent transition-colors group-hover/row:bg-[var(--sg-accent)] group-focus-visible/insert:bg-[var(--sg-accent)]"
        aria-hidden
      />
      <span
        className="pointer-events-none absolute left-1/2 bottom-0 flex h-5 w-5 -translate-x-1/2 translate-y-1/2 items-center justify-center rounded-full border border-[var(--sg-accent)] bg-white text-[var(--sg-accent)] opacity-0 shadow-sm transition-opacity group-hover/row:opacity-100 group-focus-visible/insert:opacity-100"
        aria-hidden
      >
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden>
          <path
            d="M6 1.5v9M1.5 6h9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </button>
  );
}
