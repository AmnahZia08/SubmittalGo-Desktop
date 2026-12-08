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

describe("staged preview durable flag", () => {
  it("marks and clears the quit-safe localStorage flag", async () => {
    await clearStagedPreviewEdit();
    expect(hasStagedPreviewEditFlag()).toBe(false);
    await markStagedPreviewEdit();
    expect(hasStagedPreviewEditFlag()).toBe(true);
    expect(localStorage.getItem(STAGED_PREVIEW_FLAG_KEY)).toBe("1");
    await clearStagedPreviewEdit();
    expect(hasStagedPreviewEditFlag()).toBe(false);
    expect(localStorage.getItem(STAGED_PREVIEW_FLAG_KEY)).toBeNull();
  });

  it("migrates a legacy sessionStorage flag into localStorage", async () => {
    await clearStagedPreviewEdit();
    sessionStorage.setItem(STAGED_PREVIEW_FLAG_KEY, "1");
    expect(hasStagedPreviewEditFlag()).toBe(true);
    expect(localStorage.getItem(STAGED_PREVIEW_FLAG_KEY)).toBe("1");
    expect(sessionStorage.getItem(STAGED_PREVIEW_FLAG_KEY)).toBeNull();
  });
});

describe("openPdfEditTab", () => {
  it("navigates in the same window with query params", () => {
    const assign = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      assign,
      origin: "http://localhost:3010",
    });

    openPdfEditTab({
      fileId: "att-9",
      returnTo: "/submittal-go",
      name: "Spec Sheet",
      nodeId: "node-1",
      page: 3,
    });

    expect(assign).toHaveBeenCalledTimes(1);
    const url = String(assign.mock.calls[0]![0]);
    expect(url.startsWith("/pdf-edit?")).toBe(true);
    const params = new URLSearchParams(url.slice("/pdf-edit?".length));
    expect(params.get("fileId")).toBe("att-9");
    expect(params.get("returnTo")).toBe("/submittal-go");
    expect(params.get("name")).toBe("Spec Sheet");
    expect(params.get("nodeId")).toBe("node-1");
    expect(params.get("page")).toBe("3");
  });

  it("omits optional params and ignores non-positive page", () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    openPdfEditTab({ fileId: "f", returnTo: "/", page: 0 });
    const params = new URLSearchParams(
      String(assign.mock.calls[0]![0]).slice("/pdf-edit?".length),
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
