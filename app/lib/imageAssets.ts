/**
 * User library for signature and company-stamp images.
 * Assets are stored as PNG in IndexedDB (transparency-friendly) and survive app updates.
 */

const DB_NAME = "submittal-image-assets";
const DB_VERSION = 1;
const STORE_NAME = "assets";

export type ImageAssetKind = "signature" | "stamp";

export type ImageAsset = {
  id: string;
  kind: ImageAssetKind;
  name: string;
  /** Always PNG for transparency (best for ink signatures / stamps). */
  mimeType: "image/png";
  /** Raw PNG bytes as base64 (no data: prefix). */
  dataBase64: string;
  addedAt: number;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("kind", "kind", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function runStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        const req = run(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => db.close();
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      }),
  );
}

function bytesToBase64(buf: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function isPngMagic(buf: Uint8Array): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function looksLikeImageFile(file: File): boolean {
  const type = (file.type || "").toLowerCase();
  if (type.startsWith("image/")) return true;
  const name = file.name.trim().toLowerCase();
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(name) || name.length === 0;
}

async function decodeImageFile(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Could not read “${file.name || "image"}”.`));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function rasterToPngBase64(file: File): Promise<string> {
  const img = await decodeImageFile(file);
  const width = Math.max(1, img.naturalWidth || img.width);
  const height = Math.max(1, img.naturalHeight || img.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available.");
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Failed to encode PNG."))),
      "image/png",
    );
  });
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

/** Prefer raw PNG bytes; otherwise re-encode any decodable image as PNG. */
async function fileToPngBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (isPngMagic(buf)) return bytesToBase64(buf);
  return rasterToPngBase64(file);
}

function displayName(file: File, kind: ImageAssetKind): string {
  const raw = file.name.trim() || kind;
  return raw.replace(/\.(png|jpe?g|webp|gif|bmp)$/i, "").trim() || kind;
}

export function assetDataUrl(asset: Pick<ImageAsset, "mimeType" | "dataBase64">): string {
  return `data:${asset.mimeType};base64,${asset.dataBase64}`;
}

export async function listImageAssets(kind: ImageAssetKind): Promise<ImageAsset[]> {
  const all = await runStore<ImageAsset[]>("readonly", (store) => store.getAll());
  return (all ?? [])
    .filter((a) => a.kind === kind)
    .sort((a, b) => b.addedAt - a.addedAt);
}

export async function addImageAssets(
  kind: ImageAssetKind,
  files: File[],
): Promise<ImageAsset[]> {
  if (files.length === 0) {
    throw new Error("No files selected.");
  }

  const prepared: ImageAsset[] = [];
  const failures: string[] = [];

  for (const file of files) {
    if (!looksLikeImageFile(file)) {
      failures.push(file.name || "unknown file");
      continue;
    }
    try {
      const dataBase64 = await fileToPngBase64(file);
      prepared.push({
        id: crypto.randomUUID(),
        kind,
        name: displayName(file, kind),
        mimeType: "image/png",
        dataBase64,
        addedAt: Date.now(),
      });
    } catch {
      failures.push(file.name || "unknown file");
    }
  }

  if (prepared.length === 0) {
    throw new Error(
      failures.length > 0
        ? `Could not import: ${failures.join(", ")}. Try a PNG or JPEG.`
        : "Only image files are allowed (PNG recommended).",
    );
  }

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    for (const asset of prepared) {
      store.put(asset);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });

  return prepared;
}

export async function removeImageAsset(id: string): Promise<void> {
  await runStore("readwrite", (store) => store.delete(id));
}

/** Natural pixel size of a PNG (from IHDR) or via Image decode. */
export async function measurePngBase64(
  dataBase64: string,
): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        width: Math.max(1, img.naturalWidth || img.width),
        height: Math.max(1, img.naturalHeight || img.height),
      });
    img.onerror = () => reject(new Error("Could not read image."));
    img.src = `data:image/png;base64,${dataBase64}`;
  });
}
