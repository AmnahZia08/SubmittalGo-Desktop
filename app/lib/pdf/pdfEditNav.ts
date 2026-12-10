export const PDF_EDIT_CHANNEL = "sg-pdf-edit";

/**
 * Stored-file id of the clean (overlay-free) preview PDF handed to the editor
 * when editing pages of the live preview. Edits made there are saved to the
 * preview overlay layer (previewOverlayLayer.ts), not burned into this file.
 */
export const PREVIEW_EDIT_FILE_ID = "sm-live-preview-edit";

/** Disk / IndexedDB id for an optional user-uploaded document index PDF. */
export const CUSTOM_INDEX_FILE_ID = "sm-custom-index";

export type PdfEditSavedMessage = {
  type: "saved";
  fileId: string;
  nodeId?: string;
};

export function openPdfEditTab(
  opts: {
    fileId: string;
    returnTo: string;
    name?: string;
    nodeId?: string;
    page?: number;
  },
  /**
   * In-app navigation (Next `router.push`). Keeps the app loaded, so files,
   * parsed PDFs and rendered pages already in memory survive the trip to the
   * editor and back. Falls back to a full page load when not given.
   */
  navigate?: (href: string) => void,
) {
  const params = new URLSearchParams();
  params.set("fileId", opts.fileId);
  params.set("returnTo", opts.returnTo);
  if (opts.name) params.set("name", opts.name);
  if (opts.nodeId) params.set("nodeId", opts.nodeId);
  if (opts.page != null && opts.page > 0) params.set("page", String(opts.page));
  // Same window — desktop should not spawn a second Electron/browser window.
  const href = `/pdf-edit?${params.toString()}`;
  if (navigate) {
    navigate(href);
    return;
  }
  window.location.assign(href);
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
