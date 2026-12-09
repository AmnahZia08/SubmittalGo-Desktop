/**
 * Lifecycle of the Submittal Go workspace on disk:
 *  - cleanupUnusedStoredFiles: remove files nothing refers to (startup).
 *  - clearSubmittalWorkspace: "New submittal" — drop the current submittal's
 *    form, attachments, custom index and page edits. The signature/stamp
 *    library and company documents are kept.
 */
import { getDesktopApi } from "./desktop/bridge";
import { ensureStateMigrated, removeState, writeState } from "./durableState";
import { deleteFile } from "./fileStore";
import { CUSTOM_STORAGE_KEY } from "./customSubmittalStore";
import { CUSTOM_INDEX_FILE_ID, PREVIEW_EDIT_FILE_ID } from "./pdf/pdfEditNav";
import {
  clearPreviewOverlayLayer,
  ensureLegacyPreviewStateMigrated,
  PREVIEW_OVERLAY_LAYER_KEY,
  PREVIEW_PAGE_TARGETS_KEY,
} from "./pdf/previewOverlayLayer";
import {
  ATTACHMENTS_STORAGE_KEY,
  CUSTOM_INDEX_STORAGE_KEY,
  PROJECT_DETAILS_STORAGE_KEY,
} from "./submittalPersistence";

/** Every state key that references stored files. */
const REFERENCE_KEYS = [
  ATTACHMENTS_STORAGE_KEY,
  CUSTOM_INDEX_STORAGE_KEY,
  CUSTOM_STORAGE_KEY,
  PREVIEW_OVERLAY_LAYER_KEY,
];

/**
 * Delete stored files nothing refers to any more (leftover attachments, old
 * Custom documents, stamp copies no edit uses). Runs only after every
 * reference has been migrated into the desktop store, so an upgrade can never
 * look like "nothing references these files". Errors are logged, never thrown.
 */
export async function cleanupUnusedStoredFiles(
  reason: "startup" | "new-submittal" = "startup",
): Promise<string[]> {
  const desktop = getDesktopApi();
  if (!desktop?.cleanupStoredFiles || !desktop.getState) return [];
  try {
    for (const key of REFERENCE_KEYS) await ensureStateMigrated(key);
    await ensureLegacyPreviewStateMigrated();
    const res = await desktop.cleanupStoredFiles({ reason });
    if (!res.ok) {
      console.error("[cleanup] failed", res.message);
      return [];
    }
    return res.deleted;
  } catch (err) {
    console.error("[cleanup] skipped", err);
    return [];
  }
}

/**
 * Clear the current submittal. State is cleared first, then files are deleted:
 * if the app stops halfway, the leftover files are unreferenced and the next
 * startup cleanup removes them.
 */
export async function clearSubmittalWorkspace(opts: {
  attachmentIds: string[];
  emptyProjectDetailsJson: string;
}): Promise<void> {
  await writeState(ATTACHMENTS_STORAGE_KEY, "[]");
  await writeState(PROJECT_DETAILS_STORAGE_KEY, opts.emptyProjectDetailsJson);
  await removeState(CUSTOM_INDEX_STORAGE_KEY);
  await clearPreviewOverlayLayer();
  await removeState(PREVIEW_PAGE_TARGETS_KEY);

  const failures: string[] = [];
  for (const id of [...opts.attachmentIds, CUSTOM_INDEX_FILE_ID, PREVIEW_EDIT_FILE_ID]) {
    try {
      await deleteFile(id);
    } catch (err) {
      console.error("[workspace] could not delete", id, err);
      failures.push(id);
    }
  }
  // Stamp copies used only by the cleared edits; failed deletes are retried here
  // or at next startup (they are unreferenced now).
  await cleanupUnusedStoredFiles("new-submittal");
  if (failures.length > 0) {
    console.warn(`[workspace] ${failures.length} file(s) will be removed at next start`);
  }
}
