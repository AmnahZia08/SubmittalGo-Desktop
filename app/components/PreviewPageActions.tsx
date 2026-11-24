"use client";

import { EditIcon, EyeIcon, TrashIcon } from "./ActionIcons";

const PREVIEW_ACTION =
  "sg-icon-action !h-8 !w-8 rounded-full !bg-white !text-[var(--sg-ink)] shadow-sm hover:!bg-[var(--sg-wash)]";
const PREVIEW_ACTION_DANGER =
  "sg-icon-action sg-icon-action-danger !h-8 !w-8 rounded-full !bg-white shadow-sm hover:!bg-[var(--sg-warn-soft)] hover:!text-[var(--sg-warn)]";

type Props = {
  pageLabel: string;
  onView?: () => void;
  onEdit: () => void;
  onRemove?: () => void;
};

/** White view/edit/delete chips that appear when the preview page card is hovered. */
export function PreviewPageActions({ pageLabel, onView, onEdit, onRemove }: Props) {
  return (
    <div className="absolute right-3 top-3 z-10 hidden items-center gap-1 group-hover:flex">
      {onView ? (
        <button
          type="button"
          className={PREVIEW_ACTION}
          aria-label={`View ${pageLabel}`}
          title="View"
          onClick={onView}
        >
          <EyeIcon />
        </button>
      ) : null}
      <button
        type="button"
        className={PREVIEW_ACTION}
        aria-label={`Edit ${pageLabel}`}
        title="Edit"
        onClick={onEdit}
      >
        <EditIcon />
      </button>
      {onRemove ? (
        <button
          type="button"
          className={PREVIEW_ACTION_DANGER}
          aria-label={`Remove ${pageLabel}`}
          title="Remove"
          onClick={onRemove}
        >
          <TrashIcon />
        </button>
      ) : null}
    </div>
  );
}
