import type { AttachmentRow, ProjectDetailRow } from "./pdf/generateSubmittalPdf";

export const ATTACHMENTS_STORAGE_KEY = "sm_attachments_v1";
export const PROJECT_DETAILS_STORAGE_KEY = "sm_project_details_v1";
export const CUSTOM_INDEX_STORAGE_KEY = "sm_custom_index_v1";

export type CustomIndexMeta = {
  name: string;
  size: number;
  lastModified: number;
};

export type ProjectDetailRowState = ProjectDetailRow & { id: string };

export function newDetailRow(): ProjectDetailRowState {
  return { id: crypto.randomUUID(), label: "", value: "" };
}

export function parseAttachments(raw: string | null): AttachmentRow[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed.flatMap((row: unknown) => {
      if (!row || typeof row !== "object") return [];
      const r = row as Record<string, unknown>;
      const id =
        typeof r.id === "string" && r.id.trim().length > 0
          ? r.id
          : crypto.randomUUID();
      const name = typeof r.name === "string" ? r.name : "";
      const status: AttachmentRow["status"] = r.status === "na" ? "na" : "attached";

      const storedFileName =
        typeof r.storedFileName === "string" ? r.storedFileName : undefined;
      const storedFileType =
        typeof r.storedFileType === "string" ? r.storedFileType : undefined;
      const storedFileSize =
        typeof r.storedFileSize === "number" ? r.storedFileSize : undefined;
      const storedFileLastModified =
        typeof r.storedFileLastModified === "number"
          ? r.storedFileLastModified
          : undefined;

      return [
        {
          id,
          name,
          status,
          storedFileName,
          storedFileType,
          storedFileSize,
          storedFileLastModified,
          hideHeading: r.hideHeading === true,
          remarks: typeof r.remarks === "string" ? r.remarks : undefined,
        } satisfies AttachmentRow,
      ];
    });
  } catch {
    return [];
  }
}

export function parseProjectDetails(raw: string | null): ProjectDetailRowState[] {
  if (!raw) return [newDetailRow()];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [newDetailRow()];

    const rows = parsed.flatMap((row: unknown) => {
      if (!row || typeof row !== "object") return [];
      const r = row as Record<string, unknown>;
      const id =
        typeof r.id === "string" && r.id.trim().length > 0
          ? r.id
          : crypto.randomUUID();
      const label = typeof r.label === "string" ? r.label : "";
      const value = typeof r.value === "string" ? r.value : "";
      return [{ id, label, value } satisfies ProjectDetailRowState];
    });

    return rows.length > 0 ? rows : [newDetailRow()];
  } catch {
    return [newDetailRow()];
  }
}

export function parseCustomIndexMeta(raw: string | null): CustomIndexMeta | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const r = parsed as Record<string, unknown>;
    if (typeof r.name !== "string" || typeof r.size !== "number") return null;
    return {
      name: r.name,
      size: r.size,
      lastModified: typeof r.lastModified === "number" ? r.lastModified : 0,
    };
  } catch {
    return null;
  }
}
