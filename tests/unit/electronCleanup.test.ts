import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { findOrphanedStoredFiles } = require(
  path.resolve(__dirname, "../../electron/cleanup.cjs"),
) as { findOrphanedStoredFiles: (ids: string[], state: Record<string, string>) => string[] };

const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";

describe("findOrphanedStoredFiles", () => {
  it("removes only unreferenced attachments, custom docs, index and stamp copies", () => {
    const ids = [
      A1,
      A2,
      "sm-custom-index",
      "sm-live-preview-edit",
      "cs-doc-keep",
      "cs-doc-old",
      "cs-edit-legacy",
      "ovimg.lib-1",
      "ovimg.lib-gone",
      "ovimg.ov-o2",
      "ia.lib-gone",
      "cd.doc",
      "meta.overlay-layer",
    ];
    const state = {
      sm_attachments_v1: JSON.stringify([{ id: A1, name: "Specs", status: "attached" }]),
      cs_submittal_v1: JSON.stringify({ templateStoreId: "cs-doc-keep", nodes: [{ storeId: "cs-doc-keep" }] }),
      sm_preview_overlay_layer_v1: JSON.stringify({
        version: 1,
        items: [
          { role: "cover", overlay: { id: "o1", imageRef: "lib-1" } },
          { role: "cover", overlay: { id: "o2", kind: "stamp" } },
        ],
      }),
    };
    expect(findOrphanedStoredFiles(ids, state).sort()).toEqual(
      [A2, "sm-custom-index", "cs-doc-old", "cs-edit-legacy", "ovimg.lib-gone"].sort(),
    );
  });

  it("keeps the custom index while one is set", () => {
    const out = findOrphanedStoredFiles(["sm-custom-index"], {
      sm_custom_index_v1: JSON.stringify({ name: "i.pdf", size: 1, lastModified: 0 }),
    });
    expect(out).toEqual([]);
  });

  it("skips a whole category when its state cannot be parsed", () => {
    const out = findOrphanedStoredFiles([A1, "ovimg.x", "cs-doc-1"], {
      sm_attachments_v1: "{broken",
      sm_preview_overlay_layer_v1: "{broken",
      cs_submittal_v1: "[1,2]",
    });
    expect(out).toEqual([]);
  });
});

describe("storage cleanupOrphans", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-clean-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function load() {
    const p = path.resolve(__dirname, "../../electron/storage.cjs");
    delete require.cache[p];
    return (require(p) as { createStorage: (d: string) => any }).createStorage(dir);
  }

  it("never deletes files written during this session (their reference may still be in flight)", async () => {
    const storage = load();
    storage.loadStateSync();
    await storage.writeStoredFile({ id: A1, data: Buffer.from("old") });
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(storage.filesDir, `${A1}.bin`), past, past);
    const startedAt = Date.now() - 1_000;
    await storage.writeStoredFile({ id: A2, data: Buffer.from("just added") });
    await storage.writeStoredFile({ id: "ovimg.recent", data: Buffer.from("png") });

    expect(await storage.cleanupOrphans({ olderThanMs: startedAt })).toEqual([A1]);
    expect(fs.existsSync(path.join(storage.filesDir, `${A2}.bin`))).toBe(true);

    // "New submittal" may also clear this session's unused stamp copies.
    expect(
      await storage.cleanupOrphans({ olderThanMs: startedAt, includeRecentOverlayImages: true }),
    ).toEqual(["ovimg.recent"]);
  });
});
