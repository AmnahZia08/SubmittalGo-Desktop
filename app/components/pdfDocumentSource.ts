/**
 * Stable `file` values for react-pdf <Document> built from Blob/File objects.
 *
 * Passing `{ data: Uint8Array }` hands the buffer to the pdf.js worker, which
 * detaches it. Any reload with the same object (React StrictMode re-running
 * effects in dev, a Document remount during drag-reorder, a retry) then fails
 * with "DataCloneError: ArrayBuffer … is already detached". A blob: URL can be
 * loaded any number of times, so we give pdf.js `{ url }` instead.
 *
 * One URL per Blob, shared by every thumbnail showing it, reference-counted and
 * revoked a while after the last user lets go (the delay survives StrictMode's
 * mount → unmount → mount without revoking a URL that is still in use).
 */

type Entry = {
  url: string;
  refs: number;
  retry: number;
  param: { url: string };
  revokeTimer: ReturnType<typeof setTimeout> | null;
};

const REVOKE_DELAY_MS = 60_000;
const entries = new Map<Blob, Entry>();

function scheduleRevoke(blob: Blob, entry: Entry) {
  if (entry.revokeTimer) clearTimeout(entry.revokeTimer);
  entry.revokeTimer = setTimeout(() => {
    if (entry.refs > 0) return;
    entries.delete(blob);
    URL.revokeObjectURL(entry.url);
  }, REVOKE_DELAY_MS);
}

export function canUseBlobUrls(): boolean {
  return typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
}

/** Stable `{ url }` object for this Blob (same object until retried). */
export function pdfDocumentParam(blob: Blob): { url: string } {
  let entry = entries.get(blob);
  if (!entry) {
    const url = URL.createObjectURL(blob);
    entry = { url, refs: 0, retry: 0, param: { url }, revokeTimer: null };
    entries.set(blob, entry);
    // Created during render; if nothing ever acquires it, let it go later.
    scheduleRevoke(blob, entry);
  }
  return entry.param;
}

/** Call from an effect while a Document shows this Blob. Returns the release. */
export function acquirePdfDocumentParam(blob: Blob): () => void {
  pdfDocumentParam(blob);
  const entry = entries.get(blob)!;
  entry.refs += 1;
  if (entry.revokeTimer) {
    clearTimeout(entry.revokeTimer);
    entry.revokeTimer = null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.refs -= 1;
    if (entry.refs <= 0) scheduleRevoke(blob, entry);
  };
}

/** New param object (same blob) so react-pdf retries a failed load. */
export function retryPdfDocumentParam(blob: Blob): { url: string } {
  const entry = entries.get(blob);
  if (!entry) return pdfDocumentParam(blob);
  entry.retry += 1;
  // Fragment is ignored when loading, but makes the param differ for react-pdf.
  entry.param = { url: `${entry.url}#retry-${entry.retry}` };
  return entry.param;
}

/** Test helper. */
export function resetPdfDocumentParamsForTests() {
  for (const entry of entries.values()) {
    if (entry.revokeTimer) clearTimeout(entry.revokeTimer);
  }
  entries.clear();
}
