import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPreviewOverlayLayer,
  loadPreviewOverlayLayer,
  mergePreviewOverlayLayer,
  overlaysToRoleItems,
  remapRoleOverlaysToPages,
  roleForPageTarget,
  type PreviewPageTargetSnapshot,
} from "@/app/lib/pdf/previewOverlayLayer";
import type { TextOverlay } from "@/app/lib/pdf/textOverlays";

function textOverlay(partial: Partial<TextOverlay> & { id: string; page: number }): TextOverlay {
  return {
    text: "Hello",
    x: 0.1,
    y: 0.2,
    boxW: 0.3,
    boxH: 0.05,
    fontSize: 12,
    color: "#102033",
    ...partial,
  };
}

describe("previewOverlayLayer roles", () => {
  beforeEach(async () => {
    await clearPreviewOverlayLayer();
  });

  it("assigns stable roles for cover, headings, and attachments", () => {
    expect(roleForPageTarget({}, 0)).toBe("cover");
    expect(roleForPageTarget({}, 1)).toBe("auto-index");
    expect(roleForPageTarget({ heading: true, sectionId: "a1" }, 2)).toBe("heading:a1");
    expect(roleForPageTarget({ sectionId: "a1" }, 3)).toBe("na:a1");
    expect(
      roleForPageTarget(
        { attachment: { fileId: "a1", name: "Doc", page: 2 }, sectionId: "a1" },
        4,
      ),
    ).toBe("att:a1:p2");
  });

  it("round-trips overlays across a structure change (new attachment)", async () => {
    const before: PreviewPageTargetSnapshot[] = [
      {},
      {},
      { heading: true, sectionId: "a1" },
      { attachment: { fileId: "a1", name: "Doc", page: 1 }, sectionId: "a1" },
    ];
    const stamp = textOverlay({
      id: "stamp-1",
      page: 1,
      kind: "stamp",
      text: "",
      imageBase64: "abc",
      imageMime: "image/png",
    });
    const headingNote = textOverlay({ id: "note-1", page: 3, text: "Approved" });

    const items = overlaysToRoleItems([stamp, headingNote], before);
    expect(items.map((i) => i.role)).toEqual(["cover", "heading:a1"]);

    await mergePreviewOverlayLayer(items);
    expect(loadPreviewOverlayLayer().items).toHaveLength(2);

    // New attachment inserted — cover + heading:a1 still remap.
    const after: PreviewPageTargetSnapshot[] = [
      {},
      {},
      { heading: true, sectionId: "a2" },
      { attachment: { fileId: "a2", name: "New", page: 1 }, sectionId: "a2" },
      { heading: true, sectionId: "a1" },
      { attachment: { fileId: "a1", name: "Doc", page: 1 }, sectionId: "a1" },
    ];

    const remapped = remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, after);
    expect(remapped).toHaveLength(2);
    const cover = remapped.find((o) => o.id === "stamp-1");
    const heading = remapped.find((o) => o.id === "note-1");
    expect(cover?.page).toBe(1);
    expect(heading?.page).toBe(5);
  });

  it("drops overlays whose role no longer exists", async () => {
    await mergePreviewOverlayLayer([
      {
        role: "heading:gone",
        overlay: textOverlay({ id: "x", page: 2 }),
      },
    ]);
    const remapped = remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, [{}, {}]);
    expect(remapped).toHaveLength(0);
  });

  it("persists the overlay layer in localStorage across sessionStorage clear", async () => {
    await mergePreviewOverlayLayer([
      {
        role: "cover",
        overlay: textOverlay({ id: "c1", page: 1, text: "Durable" }),
      },
    ]);
    sessionStorage.clear();
    const layer = loadPreviewOverlayLayer();
    expect(layer.items).toHaveLength(1);
    expect(layer.items[0]?.overlay.text).toBe("Durable");
  });

  it("migrates a legacy sessionStorage overlay layer into localStorage", async () => {
    await clearPreviewOverlayLayer();
    sessionStorage.setItem(
      "sm_preview_overlay_layer_v1",
      JSON.stringify({
        version: 1,
        items: [
          {
            role: "cover",
            overlay: textOverlay({ id: "legacy", page: 1, text: "From session" }),
          },
        ],
      }),
    );
    const layer = loadPreviewOverlayLayer();
    expect(layer.items[0]?.overlay.text).toBe("From session");
    expect(localStorage.getItem("sm_preview_overlay_layer_v1")).toBeTruthy();
    expect(sessionStorage.getItem("sm_preview_overlay_layer_v1")).toBeNull();
  });
});
