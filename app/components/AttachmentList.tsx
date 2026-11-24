"use client";

import type { ReactNode } from "react";
import { EditIcon, TrashIcon } from "./ActionIcons";
import { AttachmentThumb } from "./AttachmentThumb";
import { RowInsertRule } from "./RowInsertRule";
import { DragHandleButton, SortableList } from "./SortableList";
import type { AttachmentRow } from "../lib/pdf/generateSubmittalPdf";

type Props = {
  attachments: AttachmentRow[];
  thumbRevisions: Record<string, number>;
  addingAfterId: string | null;
  isAddingAttachment: boolean;
  onReorder: (next: AttachmentRow[]) => void;
  onEdit: (row: AttachmentRow) => void;
  onRemove: (id: string) => void;
  onAddBelow: (id: string) => void;
  onSelect?: (row: AttachmentRow) => void;
  addForm: ReactNode;
};

export function AttachmentList({
  attachments,
  thumbRevisions,
  addingAfterId,
  isAddingAttachment,
  onReorder,
  onEdit,
  onRemove,
  onAddBelow,
  onSelect,
  addForm,
}: Props) {
  if (attachments.length === 0) return null;

  return (
    <div>
      <SortableList
        items={attachments}
        getId={(row) => row.id}
        getAriaLabel={(row) => row.name || "Attachment"}
        onReorder={onReorder}
      >
        {(row, { index, isOver, canSort }) => (
            <div className="group/row relative">
              <div
                className={`sg-list-item min-w-0 ${onSelect ? "cursor-pointer" : ""} ${
                  isOver ? "sg-list-item-active" : ""
                }`}
                onClick={(event) => {
                  if (event.target instanceof Element && event.target.closest("button")) return;
                  onSelect?.(row);
                }}
              >
                <DragHandleButton
                  disabled={!canSort}
                  label={`Drag ${row.name || "attachment"} to reorder`}
                />
                <span className="w-5 shrink-0 text-[13px] text-[var(--sg-muted)]">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <AttachmentThumb
                  attachmentId={row.id}
                  status={row.status}
                  revision={thumbRevisions[row.id] ?? 0}
                  width={36}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold">{row.name}</div>
                  <div className="text-[13px] text-[var(--sg-muted)]">
                    {row.status === "na"
                      ? "“Not applicable” page will be inserted"
                      : row.storedFileName
                        ? row.storedFileName
                        : "Attached"}
                    {row.remarks?.trim() ? ` · ${row.remarks.trim()}` : ""}
                  </div>
                </div>
                <span className={`sg-chip ${row.status === "na" ? "sg-chip-muted" : ""}`}>
                  {row.status === "na" ? "N/A" : "Attached"}
                </span>
                {row.status === "attached" ? (
                  <button
                    type="button"
                    onClick={() => onEdit(row)}
                    className="sg-icon-action"
                    aria-label="Edit"
                    title="Edit"
                  >
                    <EditIcon />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => onRemove(row.id)}
                  className="sg-icon-action sg-icon-action-danger"
                  aria-label="Remove"
                  title="Remove"
                >
                  <TrashIcon />
                </button>
              </div>

              {isAddingAttachment && addingAfterId === row.id ? (
                addForm
              ) : (
                <RowInsertRule
                  label="Add attachment below"
                  onAdd={() => onAddBelow(row.id)}
                />
              )}
            </div>
        )}
      </SortableList>
    </div>
  );
}
