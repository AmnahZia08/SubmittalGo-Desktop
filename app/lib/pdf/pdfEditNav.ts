export const PDF_EDIT_CHANNEL = "sg-pdf-edit";

/** IndexedDB id for the staged full-submittal preview when editing generated pages. */
export const PREVIEW_EDIT_FILE_ID = "sm-live-preview-edit";

/** IndexedDB id for an optional user-uploaded document index PDF. */
export const CUSTOM_INDEX_FILE_ID = "sm-custom-index";

/**
 * Durable flag: full-preview edits were saved to PREVIEW_EDIT_FILE_ID.
 * Survives same-window remount and app quit/relaunch (localStorage).
 * Legacy sessionStorage values are migrated once on read.
 */
export const STAGED_PREVIEW_FLAG_KEY = "sm_staged_preview_v1";

function readStagedFlag(): string | null {
  try {
    const local = localStorage.getItem(STAGED_PREVIEW_FLAG_KEY);
    if (local != null) return local;
    const session = sessionStorage.getItem(STAGED_PREVIEW_FLAG_KEY);
    if (session != null) {
      localStorage.setItem(STAGED_PREVIEW_FLAG_KEY, session);
      sessionStorage.removeItem(STAGED_PREVIEW_FLAG_KEY);
      return session;
    }
  } catch {
    // ignore
  }
  return null;
}

export function markStagedPreviewEdit() {
  try {
    localStorage.setItem(STAGED_PREVIEW_FLAG_KEY, "1");
  } catch {
    // ignore
  }
  try {
    sessionStorage.removeItem(STAGED_PREVIEW_FLAG_KEY);
  } catch {
    // ignore
  }
}

export function clearStagedPreviewEdit() {
  try {
    localStorage.removeItem(STAGED_PREVIEW_FLAG_KEY);
  } catch {
    // ignore
  }
  try {
    sessionStorage.removeItem(STAGED_PREVIEW_FLAG_KEY);
  } catch {
    // ignore
  }
}

export function hasStagedPreviewEditFlag(): boolean {
  return readStagedFlag() === "1";
}

export type PdfEditSavedMessage = {
  type: "saved";
  fileId: string;
  nodeId?: string;
};

export function openPdfEditTab(opts: {
  fileId: string;
  returnTo: string;
  name?: string;
  nodeId?: string;
  page?: number;
}) {
  const params = new URLSearchParams();
  params.set("fileId", opts.fileId);
  params.set("returnTo", opts.returnTo);
  if (opts.name) params.set("name", opts.name);
  if (opts.nodeId) params.set("nodeId", opts.nodeId);
  if (opts.page != null && opts.page > 0) params.set("page", String(opts.page));
  // Same window — desktop should not spawn a second Electron/browser window.
  // Staged edits survive via IndexedDB + durable STAGED_PREVIEW_FLAG_KEY + ?edited=.
  window.location.assign(`/pdf-edit?${params.toString()}`);
}

export function notifyPdfEditSaved(fileId: string, nodeId?: string) {
  const message: PdfEditSavedMessage = { type: "saved", fileId, nodeId };
  try {
    const channel = new BroadcastChannel(PDF_EDIT_CHANNEL);
    channel.postMessage(message);
    channel.close();
  } catch {
    // BroadcastChannel unavailable — callers still handle ?edited= return.
  }
  try {
    window.opener?.postMessage({ source: PDF_EDIT_CHANNEL, ...message }, window.location.origin);
  } catch {
    // Ignore cross-origin or missing opener.
  }
}

export function subscribePdfEditSaved(
  handler: (message: PdfEditSavedMessage) => void,
): () => void {
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(PDF_EDIT_CHANNEL);
    channel.onmessage = (event: MessageEvent<PdfEditSavedMessage>) => {
      if (event.data?.type === "saved" && typeof event.data.fileId === "string") {
        handler(event.data);
      }
    };
  } catch {
    channel = null;
  }

  function onWindowMessage(event: MessageEvent) {
    if (event.origin !== window.location.origin) return;
    const data = event.data as { source?: string; type?: string; fileId?: string; nodeId?: string };
    if (data?.source !== PDF_EDIT_CHANNEL || data.type !== "saved" || typeof data.fileId !== "string") {
      return;
    }
    handler({ type: "saved", fileId: data.fileId, nodeId: data.nodeId });
  }

  window.addEventListener("message", onWindowMessage);
  return () => {
    window.removeEventListener("message", onWindowMessage);
    channel?.close();
  };
}
