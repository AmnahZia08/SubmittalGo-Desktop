import { describe, expect, it, vi } from "vitest";
import {
  CUSTOM_INDEX_FILE_ID,
  PDF_EDIT_CHANNEL,
  PREVIEW_EDIT_FILE_ID,
  STAGED_PREVIEW_FLAG_KEY,
  clearStagedPreviewEdit,
  hasStagedPreviewEditFlag,
  markStagedPreviewEdit,
  notifyPdfEditSaved,
  openPdfEditTab,
  subscribePdfEditSaved,
} from "@/app/lib/pdf/pdfEditNav";

describe("pdfEditNav constants", () => {
  it("exposes stable IndexedDB ids for preview and custom index", () => {
    expect(PREVIEW_EDIT_FILE_ID).toBe("sm-live-preview-edit");
    expect(CUSTOM_INDEX_FILE_ID).toBe("sm-custom-index");
    expect(PDF_EDIT_CHANNEL).toBe("sg-pdf-edit");
    expect(STAGED_PREVIEW_FLAG_KEY).toBe("sm_staged_preview_v1");
  });
});

describe("staged preview session flag", () => {
  it("marks and clears the desktop remount flag", () => {
    clearStagedPreviewEdit();
    expect(hasStagedPreviewEditFlag()).toBe(false);
    markStagedPreviewEdit();
    expect(hasStagedPreviewEditFlag()).toBe(true);
    expect(sessionStorage.getItem(STAGED_PREVIEW_FLAG_KEY)).toBe("1");
    clearStagedPreviewEdit();
    expect(hasStagedPreviewEditFlag()).toBe(false);
  });
});

describe("openPdfEditTab", () => {
  it("opens a new window with query params (matches web — parent stays mounted)", () => {
    const open = vi.fn(() => ({ closed: false }));
    vi.stubGlobal("open", open);

    openPdfEditTab({
      fileId: "att-9",
      returnTo: "/submittal-go",
      name: "Spec Sheet",
      nodeId: "node-1",
      page: 3,
    });

    expect(open).toHaveBeenCalledTimes(1);
    const url = String(open.mock.calls[0]![0]);
    expect(url.startsWith("/pdf-edit?")).toBe(true);
    expect(open.mock.calls[0]![1]).toBe("_blank");
    const params = new URLSearchParams(url.slice("/pdf-edit?".length));
    expect(params.get("fileId")).toBe("att-9");
    expect(params.get("returnTo")).toBe("/submittal-go");
    expect(params.get("name")).toBe("Spec Sheet");
    expect(params.get("nodeId")).toBe("node-1");
    expect(params.get("page")).toBe("3");
  });

  it("falls back to same-window navigation when popups are blocked", () => {
    const assign = vi.fn();
    vi.stubGlobal("open", vi.fn(() => null));
    vi.stubGlobal("location", { ...window.location, assign });
    openPdfEditTab({ fileId: "f", returnTo: "/" });
    expect(assign).toHaveBeenCalled();
    expect(String(assign.mock.calls[0]![0])).toContain("/pdf-edit?");
  });

  it("omits optional params and ignores non-positive page", () => {
    const open = vi.fn(() => ({ closed: false }));
    vi.stubGlobal("open", open);
    openPdfEditTab({ fileId: "f", returnTo: "/", page: 0 });
    const params = new URLSearchParams(
      String(open.mock.calls[0]![0]).slice("/pdf-edit?".length),
    );
    expect(params.get("page")).toBeNull();
    expect(params.get("name")).toBeNull();
    expect(params.get("nodeId")).toBeNull();
  });
});

describe("notifyPdfEditSaved / subscribePdfEditSaved", () => {
  it("delivers BroadcastChannel saved messages to subscribers", () => {
    const handler = vi.fn();
    const unsubscribe = subscribePdfEditSaved(handler);

    notifyPdfEditSaved(PREVIEW_EDIT_FILE_ID, "node-z");

    expect(handler).toHaveBeenCalledWith({
      type: "saved",
      fileId: PREVIEW_EDIT_FILE_ID,
      nodeId: "node-z",
    });
    unsubscribe();
  });

  it("ignores non-saved channel payloads", () => {
    const handler = vi.fn();
    const unsubscribe = subscribePdfEditSaved(handler);
    const channel = new BroadcastChannel(PDF_EDIT_CHANNEL);
    channel.postMessage({ type: "other", fileId: "x" });
    channel.postMessage({ type: "saved" }); // missing fileId
    expect(handler).not.toHaveBeenCalled();
    channel.close();
    unsubscribe();
  });

  it("accepts window.postMessage from the same origin", () => {
    const handler = vi.fn();
    const unsubscribe = subscribePdfEditSaved(handler);

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: {
          source: PDF_EDIT_CHANNEL,
          type: "saved",
          fileId: "att-1",
          nodeId: "n1",
        },
      }),
    );

    expect(handler).toHaveBeenCalledWith({
      type: "saved",
      fileId: "att-1",
      nodeId: "n1",
    });
    unsubscribe();
  });

  it("rejects window messages from other origins or wrong source", () => {
    const handler = vi.fn();
    const unsubscribe = subscribePdfEditSaved(handler);

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://evil.example",
        data: { source: PDF_EDIT_CHANNEL, type: "saved", fileId: "x" },
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { source: "other", type: "saved", fileId: "x" },
      }),
    );

    expect(handler).not.toHaveBeenCalled();
    unsubscribe();
  });
});
