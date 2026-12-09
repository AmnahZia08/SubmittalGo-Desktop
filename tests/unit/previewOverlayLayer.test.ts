import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPreviewOverlayLayer,
  loadPreviewOverlayLayer,
  mergePreviewOverlayLayer,
  OverlayLayerCorruptError,
  overlaysToRoleItems,
  PREVIEW_OVERLAY_LAYER_KEY,
  remapPreviewOverlaysAfterPageRemoval,
  remapRoleOverlaysToPages,
  removePreviewOverlaysForSection,
  replacePreviewOverlayItemsForRoles,
  roleForPageTarget,
  rolesForTargets,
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

  it("prefers the explicit role from the generator page map", () => {
    expect(roleForPageTarget({ role: "auto-index:2" }, 2)).toBe("auto-index:2");
    expect(rolesForTargets([{ role: "cover" }, { role: "auto-index" }, { role: "auto-index:2" }]))
      .toEqual(["cover", "auto-index", "auto-index:2"]);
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

    const after: PreviewPageTargetSnapshot[] = [
      {},
      {},
      { heading: true, sectionId: "a2" },
      { attachment: { fileId: "a2", name: "New", page: 1 }, sectionId: "a2" },
      { heading: true, sectionId: "a1" },
      { attachment: { fileId: "a1", name: "Doc", page: 1 }, sectionId: "a1" },
    ];

    const remapped = remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, after);
    expect(remapped.map((o) => [o.id, o.page])).toEqual([
      ["stamp-1", 1],
      ["note-1", 5],
    ]);
  });

  it("drops overlays whose role no longer exists", async () => {
    await mergePreviewOverlayLayer([
      { role: "heading:gone", overlay: textOverlay({ id: "x", page: 3 }) },
    ]);
    expect(remapRoleOverlaysToPages(loadPreviewOverlayLayer().items, [{}, {}])).toEqual([]);
    // …but keeps them stored, so they come back if the page returns.
    expect(loadPreviewOverlayLayer().items).toHaveLength(1);
  });

  it("editor save replaces the edited roles: moves and deletions persist", async () => {
    const targets: PreviewPageTargetSnapshot[] = [{ role: "cover" }, { role: "auto-index" }];
    await mergePreviewOverlayLayer([
      { role: "cover", overlay: textOverlay({ id: "keep", page: 1, x: 0.1 }) },
      { role: "cover", overlay: textOverlay({ id: "delete-me", page: 1 }) },
      { role: "heading:hidden", overlay: textOverlay({ id: "other-role", page: 9 }) },
    ]);

    // Editor loaded every overlay for these roles, moved one, deleted another.
    const edited = [textOverlay({ id: "keep", page: 1, x: 0.5 })];
    await replacePreviewOverlayItemsForRoles(
      rolesForTargets(targets),
      overlaysToRoleItems(edited, targets),
    );

    const ids = loadPreviewOverlayLayer().items.map((i) => i.overlay.id).sort();
    expect(ids).toEqual(["keep", "other-role"]);
    const kept = loadPreviewOverlayLayer().items.find((i) => i.overlay.id === "keep");
    expect(kept?.overlay.x).toBe(0.5);
  });

  it("removes every overlay of a deleted attachment section", async () => {
    await mergePreviewOverlayLayer([
      { role: "cover", overlay: textOverlay({ id: "c", page: 1 }) },
      { role: "heading:a1", overlay: textOverlay({ id: "h", page: 3 }) },
      { role: "na:a1", overlay: textOverlay({ id: "n", page: 4 }) },
      { role: "att:a1:p2", overlay: textOverlay({ id: "p", page: 5 }) },
      { role: "att:a10:p1", overlay: textOverlay({ id: "other", page: 6 }) },
    ]);
    await removePreviewOverlaysForSection("a1");
    expect(loadPreviewOverlayLayer().items.map((i) => i.overlay.id).sort()).toEqual([
      "c",
      "other",
    ]);
  });

  it("shifts attachment-page overlays when a page is removed from the file", async () => {
    await mergePreviewOverlayLayer([
      { role: "att:f1:p1", overlay: textOverlay({ id: "p1", page: 3 }) },
      { role: "att:f1:p2", overlay: textOverlay({ id: "p2", page: 4 }) },
      { role: "att:f1:p3", overlay: textOverlay({ id: "p3", page: 5 }) },
      { role: "att:f2:p3", overlay: textOverlay({ id: "other", page: 8 }) },
    ]);
    await remapPreviewOverlaysAfterPageRemoval("f1", 2);
    const roles = Object.fromEntries(
      loadPreviewOverlayLayer().items.map((i) => [i.overlay.id, i.role]),
    );
    expect(roles).toEqual({ p1: "att:f1:p1", p3: "att:f1:p2", other: "att:f2:p3" });
  });

  it("refuses to treat a corrupt layer as empty (which would wipe edits on save)", async () => {
    localStorage.setItem(PREVIEW_OVERLAY_LAYER_KEY, "{not json");
    expect(() => loadPreviewOverlayLayer()).toThrow(OverlayLayerCorruptError);
    await expect(
      mergePreviewOverlayLayer([{ role: "cover", overlay: textOverlay({ id: "n", page: 1 }) }]),
    ).rejects.toThrow(OverlayLayerCorruptError);
    expect(localStorage.getItem(PREVIEW_OVERLAY_LAYER_KEY)).toBe("{not json");
  });
});
