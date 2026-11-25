import { describe, expect, it } from "vitest";
import {
  addImageAssets,
  assetDataUrl,
  listImageAssets,
  removeImageAsset,
  type ImageAsset,
} from "@/app/lib/imageAssets";
import { TINY_PNG_BASE64 } from "../helpers/pdfFixtures";

describe("assetDataUrl", () => {
  it("builds a data URL from mime + base64", () => {
    expect(
      assetDataUrl({ mimeType: "image/png", dataBase64: "abc" }),
    ).toBe("data:image/png;base64,abc");
  });
});

describe("imageAssets IndexedDB (manual put via IDB)", () => {
  async function seed(asset: ImageAsset) {
    const open = indexedDB.open("submittal-image-assets", 1);
    await new Promise<void>((resolve, reject) => {
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("assets")) {
          const store = db.createObjectStore("assets", { keyPath: "id" });
          store.createIndex("kind", "kind", { unique: false });
        }
      };
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("assets", "readwrite");
        tx.objectStore("assets").put(asset);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
      open.onerror = () => reject(open.error);
    });
  }

  it("lists assets filtered by kind, newest first", async () => {
    await seed({
      id: "s1",
      kind: "signature",
      name: "old",
      mimeType: "image/png",
      dataBase64: TINY_PNG_BASE64,
      addedAt: 100,
    });
    await seed({
      id: "s2",
      kind: "signature",
      name: "new",
      mimeType: "image/png",
      dataBase64: TINY_PNG_BASE64,
      addedAt: 200,
    });
    await seed({
      id: "t1",
      kind: "stamp",
      name: "stamp",
      mimeType: "image/png",
      dataBase64: TINY_PNG_BASE64,
      addedAt: 300,
    });

    const signatures = await listImageAssets("signature");
    expect(signatures.map((a) => a.id)).toEqual(["s2", "s1"]);
    expect(await listImageAssets("stamp")).toHaveLength(1);

    await removeImageAsset("s2");
    expect((await listImageAssets("signature")).map((a) => a.id)).toEqual(["s1"]);
  });
});

describe("addImageAssets validation", () => {
  it("throws when no files are selected", async () => {
    await expect(addImageAssets("signature", [])).rejects.toThrow(
      "No files selected.",
    );
  });

  it("throws when every file is non-image", async () => {
    const bad = new File(["x"], "notes.txt", { type: "text/plain" });
    await expect(addImageAssets("stamp", [bad])).rejects.toThrow(
      /Could not import|Only image/,
    );
  });
});
