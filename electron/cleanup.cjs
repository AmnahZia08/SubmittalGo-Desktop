/**
 * Decides which stored files nothing refers to any more (pure; no I/O).
 *
 * Only these kinds are ever candidates:
 *   - submittal attachments (UUID ids) not in the attachments list
 *   - the custom index file when no custom index is set
 *   - Custom submittal documents (cs-doc-*, cs-edit-*) not in the custom workspace
 *   - placed-stamp image copies (ovimg.*) no page edit uses
 * Library stamps (ia.*), company documents (cd.*), legacy records (meta.*) and
 * the editor's preview file are never touched. If a state value that decides a
 * category cannot be parsed, that whole category is skipped.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KEYS = {
  attachments: "sm_attachments_v1",
  customIndex: "sm_custom_index_v1",
  customSubmittal: "cs_submittal_v1",
  overlayLayer: "sm_preview_overlay_layer_v1",
};
const CUSTOM_INDEX_FILE_ID = "sm-custom-index";

function parseJson(raw) {
  if (raw == null || raw === "") return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, value: null };
  }
}

/**
 * @param {string[]} ids stored-file ids (as listed on disk)
 * @param {Record<string, string>} state durable state snapshot
 * @returns {string[]} ids safe to delete
 */
function findOrphanedStoredFiles(ids, state) {
  const out = [];

  const attachments = parseJson(state[KEYS.attachments]);
  const attachmentIds = new Set();
  const attachmentsOk =
    attachments.ok && (attachments.value == null || Array.isArray(attachments.value));
  if (attachmentsOk && Array.isArray(attachments.value)) {
    for (const row of attachments.value) {
      if (row && typeof row.id === "string") attachmentIds.add(row.id);
    }
  }

  const customIndex = parseJson(state[KEYS.customIndex]);

  const custom = parseJson(state[KEYS.customSubmittal]);
  const customIds = new Set();
  const customOk =
    custom.ok && (custom.value == null || (typeof custom.value === "object" && !Array.isArray(custom.value)));
  if (customOk && custom.value) {
    if (typeof custom.value.templateStoreId === "string") customIds.add(custom.value.templateStoreId);
    if (Array.isArray(custom.value.nodes)) {
      for (const node of custom.value.nodes) {
        if (node && typeof node.storeId === "string") customIds.add(node.storeId);
      }
    }
  }

  const layer = parseJson(state[KEYS.overlayLayer]);
  const imageKeys = new Set();
  const layerOk =
    layer.ok &&
    (layer.value == null || (layer.value && typeof layer.value === "object" && Array.isArray(layer.value.items)));
  if (layerOk && layer.value) {
    for (const item of layer.value.items) {
      const overlay = item && item.overlay;
      if (!overlay || typeof overlay !== "object") continue;
      if (typeof overlay.imageRef === "string") imageKeys.add(overlay.imageRef);
      if (typeof overlay.assetId === "string") imageKeys.add(overlay.assetId);
      if (typeof overlay.id === "string") imageKeys.add(`ov-${overlay.id}`);
    }
  }

  for (const id of ids) {
    if (UUID_RE.test(id)) {
      if (attachmentsOk && !attachmentIds.has(id)) out.push(id);
    } else if (id === CUSTOM_INDEX_FILE_ID) {
      if (customIndex.ok && customIndex.value == null) out.push(id);
    } else if (id.startsWith("cs-doc-") || id.startsWith("cs-edit-")) {
      if (customOk && !customIds.has(id)) out.push(id);
    } else if (id.startsWith("ovimg.")) {
      if (layerOk && !imageKeys.has(id.slice("ovimg.".length))) out.push(id);
    }
  }
  return out;
}

module.exports = { findOrphanedStoredFiles, UUID_RE };
