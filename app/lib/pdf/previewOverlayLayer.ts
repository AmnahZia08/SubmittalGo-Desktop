/**
 * Overlay layer for the Submittal Go live preview.
 *
 * Edits made on the full preview (cover, index, headings, N/A pages and any
 * attachment page reached from the preview editor) are stored here as data,
 * keyed by a stable page role, and are never the only copy burned into a PDF.
 * The preview, Generate and "Open in Custom" all rebuild the PDF from the form
 * and re-apply this layer, so the result is the same every time: after Save,
 * after form changes, after a restart.
 *
 * Storage: app/lib/durableState.ts (userData/state on desktop). Stamp and
 * signature images are stored as separate snapshots (app/lib/imageAssets.ts)
 * so the JSON stays small and deleting a library item never blanks a page.
 */
import {
  getImageAsset,
  getOverlayImageSnapshot,
  saveOverlayImageSnapshot,
} from "../imageAssets";
import {
  deleteJsonDiskRecord,
  isDiskStoreAvailable,
  readJsonDiskRecord,
} from "../desktop/diskRecordStore";
import { readState, removeState, writeState } from "../durableState";
import { applyTextOverlaysToPdf, isImageOverlay, type TextOverlay } from "./textOverlays";

export const PREVIEW_OVERLAY_LAYER_KEY = "sm_preview_overlay_layer_v1";
export const PREVIEW_PAGE_TARGETS_KEY = "sm_preview_page_targets_v1";

/** 0.1.4 kept these as disk JSON records; migrated once into durable state. */
const LEGACY_OVERLAY_DISK_ID = "overlay-layer";
const LEGACY_DISK_IDS = ["overlay-layer", "page-targets", "staged-flag"];
const LEGACY_LOCAL_KEYS = ["sm_staged_preview_v1"];

export type PreviewPageTargetSnapshot = {
  /** Stable page identity that survives regenerate / reordering. */
  role?: string;
  attachment?: { fileId: string; name: string; page: number };
  sectionId?: string;
  heading?: boolean;
};

export type PreviewOverlayItem = {
  role: string;
  overlay: TextOverlay;
};

export type PreviewOverlayLayer = {
  version: 1;
  items: PreviewOverlayItem[];
};

export class OverlayLayerCorruptError extends Error {
  constructor() {
    super(
      "Saved page edits could not be read. Nothing was changed — please restart Submittal Go.",
    );
    this.name = "OverlayLayerCorruptError";
  }
}

/* ------------------------------------------------------------------ roles */

export function roleForPageTarget(
  target: PreviewPageTargetSnapshot | undefined,
  index: number,
): string {
  if (target?.role) return target.role;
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

export function rolesForTargets(targets: PreviewPageTargetSnapshot[]): string[] {
  return targets.map((target, index) => roleForPageTarget(target, index));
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
    const role = roleForPageTarget(target, index);
    if (!roleToPage.has(role)) roleToPage.set(role, index + 1);
  });

  const out: TextOverlay[] = [];
  for (const item of items) {
    const page = roleToPage.get(item.role);
    if (page == null) continue;
    out.push({ ...item.overlay, page });
  }
  return out;
}

/* --------------------------------------------------------- image payloads */

function imageKeyFor(overlay: TextOverlay): string {
  return overlay.imageRef || overlay.assetId || `ov-${overlay.id}`;
}

/** Strip bulky PNG payloads when a snapshot / library id can reload them. */
export function slimOverlayForPersistence(overlay: TextOverlay): TextOverlay {
  if (
    (overlay.kind === "stamp" || overlay.kind === "signature") &&
    (overlay.imageRef || overlay.assetId)
  ) {
    const { imageBase64: _drop, ...rest } = overlay;
    return { ...rest };
  }
  return { ...overlay };
}

/**
 * Save each placed image as its own snapshot and return overlays that reference
 * it. Without disk storage (browser/tests) the bytes stay inline.
 */
async function persistOverlayImages(items: PreviewOverlayItem[]): Promise<PreviewOverlayItem[]> {
  if (!isDiskStoreAvailable()) return items.map((item) => ({ ...item, overlay: { ...item.overlay } }));
  const out: PreviewOverlayItem[] = [];
  for (const item of items) {
    const overlay = item.overlay;
    if (isImageOverlay(overlay) && overlay.imageBase64) {
      const key = imageKeyFor(overlay);
      await saveOverlayImageSnapshot(key, overlay.imageBase64);
      out.push({ role: item.role, overlay: slimOverlayForPersistence({ ...overlay, imageRef: key }) });
    } else {
      out.push({ role: item.role, overlay: { ...overlay } });
    }
  }
  return out;
}

/**
 * Attach image bytes to stamp/signature overlays before burn or on-screen use.
 * Order: placed snapshot → library asset. Read errors propagate (never "blank").
 */
export async function resolveOverlayImages(
  overlays: TextOverlay[],
): Promise<TextOverlay[]> {
  const out: TextOverlay[] = [];
  for (const overlay of overlays) {
    if (isImageOverlay(overlay) && !overlay.imageBase64) {
      const snapshotKey = overlay.imageRef || overlay.assetId;
      const snapshot = snapshotKey ? await getOverlayImageSnapshot(snapshotKey) : null;
      if (snapshot) {
        out.push({ ...overlay, imageBase64: snapshot, imageMime: "image/png" });
        continue;
      }
      if (overlay.assetId) {
        const asset = await getImageAsset(overlay.assetId);
        if (asset) {
          out.push({ ...overlay, imageBase64: asset.dataBase64, imageMime: "image/png" });
          continue;
        }
      }
    }
    out.push(overlay);
  }
  return out;
}

/* ---------------------------------------------------------- layer storage */

function parseLayer(raw: string): PreviewOverlayLayer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OverlayLayerCorruptError();
  }
  if (!parsed || typeof parsed !== "object") throw new OverlayLayerCorruptError();
  const items = (parsed as { items?: unknown }).items;
  if (!Array.isArray(items)) throw new OverlayLayerCorruptError();
  const cleaned: PreviewOverlayItem[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== "object") continue;
    const role = (entry as { role?: unknown }).role;
    const overlay = (entry as { overlay?: unknown }).overlay;
    if (typeof role !== "string" || !overlay || typeof overlay !== "object") continue;
    if (typeof (overlay as { id?: unknown }).id !== "string") continue;
    cleaned.push({ role, overlay: { ...(overlay as TextOverlay) } });
  }
  return { version: 1, items: cleaned };
}

/** Current layer. Throws OverlayLayerCorruptError rather than returning empty. */
export function loadPreviewOverlayLayer(): PreviewOverlayLayer {
  const raw = readState(PREVIEW_OVERLAY_LAYER_KEY);
  if (raw == null || raw === "") return { version: 1, items: [] };
  return parseLayer(raw);
}

async function writeLayer(items: PreviewOverlayItem[]) {
  const persisted = await persistOverlayImages(items);
  const layer: PreviewOverlayLayer = { version: 1, items: persisted };
  await writeState(PREVIEW_OVERLAY_LAYER_KEY, JSON.stringify(layer));
  return layer;
}

export async function savePreviewOverlayLayer(layer: PreviewOverlayLayer) {
  return writeLayer(layer.items);
}

/** Merge new items by overlay id (later wins). Keeps everything else. */
export async function mergePreviewOverlayLayer(items: PreviewOverlayItem[]) {
  const byId = new Map<string, PreviewOverlayItem>();
  for (const item of loadPreviewOverlayLayer().items) byId.set(item.overlay.id, item);
  for (const item of items) byId.set(item.overlay.id, item);
  return writeLayer(Array.from(byId.values()));
}

/**
 * Editor save: the editor loaded every overlay for `roles`, so its result fully
 * replaces those roles (moves, edits and deletions all persist). Items for
 * other roles (pages not in this preview right now) are kept untouched.
 */
export async function replacePreviewOverlayItemsForRoles(
  roles: Iterable<string>,
  items: PreviewOverlayItem[],
) {
  const replaced = new Set(roles);
  const kept = loadPreviewOverlayLayer().items.filter((item) => !replaced.has(item.role));
  return writeLayer([...kept, ...items]);
}

/** Drop every overlay that belongs to an attachment section (row removed). */
export async function removePreviewOverlaysForSection(sectionId: string) {
  const layer = loadPreviewOverlayLayer();
  const next = layer.items.filter((item) => {
    const role = item.role;
    return !(
      role === `heading:${sectionId}` ||
      role.startsWith(`heading:${sectionId}:`) ||
      role === `na:${sectionId}` ||
      role.startsWith(`na:${sectionId}:`) ||
      role.startsWith(`att:${sectionId}:p`)
    );
  });
  if (next.length === layer.items.length) return layer;
  return writeLayer(next);
}

/** Keep attachment-page overlays aligned after one page is removed from a file. */
export async function remapPreviewOverlaysAfterPageRemoval(
  fileId: string,
  removedPage: number,
) {
  const layer = loadPreviewOverlayLayer();
  const prefix = `att:${fileId}:p`;
  let changed = false;
  const next: PreviewOverlayItem[] = [];
  for (const item of layer.items) {
    if (!item.role.startsWith(prefix)) {
      next.push(item);
      continue;
    }
    const page = Number.parseInt(item.role.slice(prefix.length), 10);
    if (!Number.isFinite(page)) {
      next.push(item);
      continue;
    }
    if (page === removedPage) {
      changed = true;
      continue;
    }
    if (page > removedPage) {
      changed = true;
      next.push({ ...item, role: `${prefix}${page - 1}` });
      continue;
    }
    next.push(item);
  }
  if (!changed) return layer;
  return writeLayer(next);
}

export async function clearPreviewOverlayLayer() {
  await removeState(PREVIEW_OVERLAY_LAYER_KEY);
}

/* ------------------------------------------------------------ page targets */

/** Page map of the PDF handed to the preview editor (so it can map pages ↔ roles). */
export async function stashPreviewPageTargets(targets: PreviewPageTargetSnapshot[]) {
  await writeState(PREVIEW_PAGE_TARGETS_KEY, JSON.stringify(targets));
}

export function readStashedPreviewPageTargets(): PreviewPageTargetSnapshot[] {
  try {
    const raw = readState(PREVIEW_PAGE_TARGETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PreviewPageTargetSnapshot[]) : [];
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------- migration */

let legacyMigration: Promise<void> | null = null;

/**
 * One-time move of the 0.1.4 disk JSON records into durable state, and removal
 * of the obsolete "staged preview" flag. Safe to call repeatedly.
 */
export function ensureLegacyPreviewStateMigrated(): Promise<void> {
  if (!legacyMigration) {
    legacyMigration = (async () => {
      for (const key of LEGACY_LOCAL_KEYS) {
        try {
          localStorage.removeItem(key);
          sessionStorage.removeItem(key);
        } catch {
          // ignore
        }
      }
      if (!isDiskStoreAvailable()) return;
      if (readState(PREVIEW_OVERLAY_LAYER_KEY) == null) {
        const legacy = await readJsonDiskRecord(LEGACY_OVERLAY_DISK_ID);
        if (legacy != null) {
          parseLayer(legacy); // validate before adopting
          await writeState(PREVIEW_OVERLAY_LAYER_KEY, legacy);
        }
      }
      for (const id of LEGACY_DISK_IDS) {
        await deleteJsonDiskRecord(id).catch(() => undefined);
      }
    })().catch((err) => {
      legacyMigration = null;
      throw err;
    });
  }
  return legacyMigration;
}

/** Test helper. */
export function resetPreviewOverlayMigrationForTests() {
  legacyMigration = null;
}

/* ------------------------------------------------------------------ apply */

/**
 * Burn the stored overlay layer onto a freshly generated submittal PDF.
 * `compress` defaults to false (live preview); Generate passes true.
 */
export async function applyStoredOverlayLayerToPdf(
  file: File,
  targets: PreviewPageTargetSnapshot[],
  opts: { compress?: boolean } = {},
): Promise<{ file: File; hasLayerEdits: boolean; stillOverLimit: boolean }> {
  await ensureLegacyPreviewStateMigrated();
  const remapped = remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, targets);
  if (remapped.length === 0) {
    return { file, hasLayerEdits: false, stillOverLimit: false };
  }
  const resolved = await resolveOverlayImages(remapped);
  const applied = await applyTextOverlaysToPdf(file, resolved, {
    compress: opts.compress ?? false,
  });
  return {
    file: applied.file,
    hasLayerEdits: true,
    stillOverLimit: applied.stillOverLimit,
  };
}
