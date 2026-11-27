/**
 * Role-keyed overlays for generated submittal pages (cover, index, headings, NA).
 *
 * Attachment-page edits live on the attachment files in IndexedDB. Generated-page
 * edits used to live only as burned pixels in PREVIEW_EDIT_FILE_ID, so any form
 * change that regenerated the PDF wiped stamps/text/signatures. This layer is the
 * source of truth for those generated-page overlays and is re-applied after every
 * regenerate.
 */
import { applyTextOverlaysToPdf, type TextOverlay } from "./textOverlays";

export const PREVIEW_OVERLAY_LAYER_KEY = "sm_preview_overlay_layer_v1";
export const PREVIEW_PAGE_TARGETS_KEY = "sm_preview_page_targets_v1";

export type PreviewPageTargetSnapshot = {
  attachment?: { fileId: string; name: string; page: number };
  sectionId?: string;
  heading?: boolean;
};

export type PreviewOverlayItem = {
  /** Stable page identity that survives regenerate / reordering. */
  role: string;
  overlay: TextOverlay;
};

export type PreviewOverlayLayer = {
  version: 1;
  items: PreviewOverlayItem[];
};

export function roleForPageTarget(
  target: PreviewPageTargetSnapshot | undefined,
  index: number,
): string {
  if (target?.attachment) {
    return `att:${target.attachment.fileId}:p${target.attachment.page}`;
  }
  if (target?.heading && target.sectionId) {
    return `heading:${target.sectionId}`;
  }
  if (target?.sectionId) {
    return `na:${target.sectionId}`;
  }
  if (index === 0) return "cover";
  if (index === 1) return "auto-index";
  return `gen:${index}`;
}

export function overlaysToRoleItems(
  overlays: TextOverlay[],
  targets: PreviewPageTargetSnapshot[],
): PreviewOverlayItem[] {
  const items: PreviewOverlayItem[] = [];
  for (const overlay of overlays) {
    const index = overlay.page - 1;
    if (index < 0 || index >= targets.length) continue;
    items.push({
      role: roleForPageTarget(targets[index], index),
      overlay: { ...overlay },
    });
  }
  return items;
}

export function remapRoleOverlaysToPages(
  items: PreviewOverlayItem[],
  targets: PreviewPageTargetSnapshot[],
): TextOverlay[] {
  const roleToPage = new Map<string, number>();
  targets.forEach((target, index) => {
    roleToPage.set(roleForPageTarget(target, index), index + 1);
  });

  const out: TextOverlay[] = [];
  for (const item of items) {
    const page = roleToPage.get(item.role);
    if (page == null) continue;
    out.push({ ...item.overlay, page });
  }
  return out;
}

export function loadPreviewOverlayLayer(): PreviewOverlayLayer {
  try {
    const raw = sessionStorage.getItem(PREVIEW_OVERLAY_LAYER_KEY);
    if (!raw) return { version: 1, items: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { version: 1, items: [] };
    const items = (parsed as { items?: unknown }).items;
    if (!Array.isArray(items)) return { version: 1, items: [] };
    const cleaned: PreviewOverlayItem[] = [];
    for (const entry of items) {
      if (!entry || typeof entry !== "object") continue;
      const role = (entry as { role?: unknown }).role;
      const overlay = (entry as { overlay?: unknown }).overlay;
      if (typeof role !== "string" || !overlay || typeof overlay !== "object") continue;
      cleaned.push({
        role,
        overlay: { ...(overlay as TextOverlay) },
      });
    }
    return { version: 1, items: cleaned };
  } catch {
    return { version: 1, items: [] };
  }
}

export function savePreviewOverlayLayer(layer: PreviewOverlayLayer) {
  try {
    sessionStorage.setItem(PREVIEW_OVERLAY_LAYER_KEY, JSON.stringify(layer));
  } catch {
    // Quota / private mode — regenerate still works; overlays may not survive.
  }
}

/** Merge new items by overlay id (later wins). */
export function mergePreviewOverlayLayer(items: PreviewOverlayItem[]) {
  const current = loadPreviewOverlayLayer();
  const byId = new Map<string, PreviewOverlayItem>();
  for (const item of current.items) {
    byId.set(item.overlay.id, item);
  }
  for (const item of items) {
    byId.set(item.overlay.id, item);
  }
  const next: PreviewOverlayLayer = {
    version: 1,
    items: Array.from(byId.values()),
  };
  savePreviewOverlayLayer(next);
  return next;
}

export function clearPreviewOverlayLayer() {
  try {
    sessionStorage.removeItem(PREVIEW_OVERLAY_LAYER_KEY);
  } catch {
    // ignore
  }
}

export function stashPreviewPageTargets(targets: PreviewPageTargetSnapshot[]) {
  try {
    sessionStorage.setItem(PREVIEW_PAGE_TARGETS_KEY, JSON.stringify(targets));
  } catch {
    // ignore
  }
}

export function readStashedPreviewPageTargets(): PreviewPageTargetSnapshot[] {
  try {
    const raw = sessionStorage.getItem(PREVIEW_PAGE_TARGETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PreviewPageTargetSnapshot[]) : [];
  } catch {
    return [];
  }
}

/**
 * Re-apply the stored generated-page overlay layer onto a freshly built PDF.
 * Used after form/attachment changes so stamps/text survive regenerate.
 */
export async function applyStoredOverlayLayerToPdf(
  file: File,
  targets: PreviewPageTargetSnapshot[],
): Promise<{ file: File; hasLayerEdits: boolean; stillOverLimit: boolean }> {
  const remapped = remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, targets);
  if (remapped.length === 0) {
    return { file, hasLayerEdits: false, stillOverLimit: false };
  }
  const applied = await applyTextOverlaysToPdf(file, remapped);
  return {
    file: applied.file,
    hasLayerEdits: true,
    stillOverLimit: applied.stillOverLimit,
  };
}

