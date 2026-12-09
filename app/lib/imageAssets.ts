/**
 * User library for signature and company-stamp images.
 * Desktop: PNG bytes on disk under userData (reliable on Windows).
 * Browser: IndexedDB. Desktop also best-effort mirrors to IndexedDB and migrates
 * any legacy IndexedDB library to disk on first list.
 *
 * Signature/stamp uploads use @imgly/background-removal (lazy-loaded on first use).
 * If that fails, a canvas paper knock-out is used as fallback. Result is always PNG.
 */

import {
  deleteDiskRecord,
  isDiskStoreAvailable,
  listDiskRecords,
  readDiskRecord,
  writeDiskRecord,
} from "./desktop/diskRecordStore";

const IMAGE_DISK_PREFIX = "ia";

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

let dbPromise: Promise<IDBDatabase> | null = null;

/** Test helper: drop the cached connection after IndexedDB.deleteDatabase. */
export function resetImageAssetsForTests() {
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available in this browser."));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("kind", "kind", { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Already closing / closed.
        }
        dbPromise = null;
      };
      settled = true;
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      if (!settled) {
        settled = true;
        reject(req.error ?? new Error("Could not open signature library storage."));
      }
    };
    req.onblocked = () => {
      // Another tab holds an older version open; keep waiting for onsuccess/onerror.
    };
  });
  return dbPromise;
}

function isRecoverableIdbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  // Closed / closing connection, or store briefly unavailable after a version change.
  return (
    name === "InvalidStateError" ||
    name === "InvalidAccessError" ||
    name === "NotFoundError" ||
    name === "AbortError"
  );
}

/** Run a single-request IDB op; reopen once if the cached connection was closed. */
async function runStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const attempt = (): Promise<T> =>
    openDb().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          let tx: IDBTransaction;
          try {
            tx = db.transaction(STORE_NAME, mode);
          } catch (err) {
            dbPromise = null;
            reject(err);
            return;
          }
          const store = tx.objectStore(STORE_NAME);
          const req = run(store);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
        }),
    );

  try {
    return await attempt();
  } catch (err) {
    if (!isRecoverableIdbError(err)) throw err;
    dbPromise = null;
    return attempt();
  }
}

/** Multi-request write helper; never closes the shared connection. */
async function runReadwrite(run: (store: IDBObjectStore) => void): Promise<void> {
  const attempt = (): Promise<void> =>
    openDb().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          let tx: IDBTransaction;
          try {
            tx = db.transaction(STORE_NAME, "readwrite");
          } catch (err) {
            dbPromise = null;
            reject(err);
            return;
          }
          try {
            run(tx.objectStore(STORE_NAME));
          } catch (err) {
            try {
              tx.abort();
            } catch {
              // ignore
            }
            reject(err);
            return;
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
        }),
    );

  try {
    await attempt();
  } catch (err) {
    if (!isRecoverableIdbError(err)) throw err;
    dbPromise = null;
    await attempt();
  }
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
  return /\.(png|jpe?g|webp|gif|bmp|heic|heif|tiff?)$/i.test(name) || name.length === 0;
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

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function colorDistance(
  r: number,
  g: number,
  b: number,
  br: number,
  bg: number,
  bb: number,
): number {
  const dr = r - br;
  const dg = g - bg;
  const db = b - bb;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Sample corners to estimate paper/background color (typical photo signatures). */
function sampleBackgroundRgb(data: Uint8ClampedArray, width: number, height: number) {
  const points = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
    [Math.floor(width / 2), 0],
    [Math.floor(width / 2), height - 1],
  ] as const;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let n = 0;
  for (const [x, y] of points) {
    const i = (y * width + x) * 4;
    // Ignore already-transparent samples.
    if (data[i + 3]! < 16) continue;
    rSum += data[i]!;
    gSum += data[i + 1]!;
    bSum += data[i + 2]!;
    n += 1;
  }
  if (n === 0) return { r: 255, g: 255, b: 255 };
  return {
    r: Math.round(rSum / n),
    g: Math.round(gSum / n),
    b: Math.round(bSum / n),
  };
}

function countTransparentRatio(data: Uint8ClampedArray): number {
  let transparent = 0;
  const pixels = data.length / 4;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! < 16) transparent += 1;
  }
  return pixels === 0 ? 0 : transparent / pixels;
}

/**
 * Knock out paper / near-background pixels so only ink or stamp pigment remains.
 * Soft falloff keeps anti-aliased stroke edges from looking cut off.
 */
function removePaperBackground(imageData: ImageData): void {
  const { data, width, height } = imageData;
  // Already mostly transparent — leave as-is (user uploaded a cutout PNG).
  if (countTransparentRatio(data) > 0.12) return;

  const bg = sampleBackgroundRgb(data, width, height);
  const bgLum = luminance(bg.r, bg.g, bg.b);

  // Tighter on light paper; a bit looser if the photo is darker overall.
  const colorThreshold = bgLum >= 200 ? 42 : 55;
  const softRange = 28;
  const whiteFloor = Math.max(210, bgLum - 8);

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]!;
    if (a < 8) {
      data[i + 3] = 0;
      continue;
    }

    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const lum = luminance(r, g, b);
    const dist = colorDistance(r, g, b, bg.r, bg.g, bg.b);

    // Near paper color or very light → transparent / soft fade.
    let alpha = a;
    if (dist <= colorThreshold || lum >= whiteFloor) {
      alpha = 0;
    } else if (dist < colorThreshold + softRange) {
      const t = (dist - colorThreshold) / softRange;
      alpha = Math.round(a * t);
    } else if (lum > whiteFloor - softRange) {
      const t = (whiteFloor - lum) / softRange;
      alpha = Math.min(alpha, Math.round(a * Math.max(0, t)));
    }

    data[i + 3] = alpha;
  }
}

async function canvasToPngBase64(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Failed to encode PNG."))),
      "image/png",
    );
  });
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

/** Canvas + heuristic paper knock-out (used as fallback). */
async function rasterToPngBase64Fallback(
  file: File,
  opts: { removeBackground: boolean },
): Promise<string> {
  const img = await decodeImageFile(file);
  const width = Math.max(1, img.naturalWidth || img.width);
  const height = Math.max(1, img.naturalHeight || img.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is not available.");
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0);

  if (opts.removeBackground) {
    const imageData = ctx.getImageData(0, 0, width, height);
    removePaperBackground(imageData);
    ctx.putImageData(imageData, 0, 0);
  }

  return canvasToPngBase64(canvas);
}

type ImglyRemoveBackground = (
  image: Blob | File | ImageData | ArrayBuffer | Uint8Array | URL | string,
  configuration?: {
    debug?: boolean;
    model?: "isnet" | "isnet_fp16" | "isnet_quint8";
    output?: { format?: "image/png" | "image/jpeg" | "image/webp"; type?: "foreground" };
  },
) => Promise<Blob>;

/** Lazily load @imgly/background-removal (and its ONNX model) only on first use. */
let imglyRemoveBackgroundPromise: Promise<ImglyRemoveBackground | null> | null = null;

function loadImglyRemoveBackground(): Promise<ImglyRemoveBackground | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!imglyRemoveBackgroundPromise) {
    imglyRemoveBackgroundPromise = import("@imgly/background-removal")
      .then((mod) => {
        const candidate = (mod as { default?: unknown; removeBackground?: unknown }).default
          ?? (mod as { removeBackground?: unknown }).removeBackground;
        return typeof candidate === "function"
          ? (candidate as ImglyRemoveBackground)
          : null;
      })
      .catch(() => null);
  }
  return imglyRemoveBackgroundPromise;
}

/**
 * Try IMG.LY ML background removal; on any failure use the canvas heuristic.
 * The package + model are not loaded until the first signature/stamp upload.
 */
async function removeBackgroundToPngBase64(file: File): Promise<string> {
  try {
    const removeBackground = await loadImglyRemoveBackground();
    if (!removeBackground) {
      return rasterToPngBase64Fallback(file, { removeBackground: true });
    }

    // Smaller quantized model is enough for signatures/stamps and loads faster.
    const blob = await removeBackground(file, {
      model: "isnet_quint8",
      output: { format: "image/png", type: "foreground" },
    });
    if (!blob || blob.size < 32) {
      return rasterToPngBase64Fallback(file, { removeBackground: true });
    }
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    return rasterToPngBase64Fallback(file, { removeBackground: true });
  }
}

/**
 * Prefer raw PNG bytes when no processing is needed; otherwise re-encode.
 * Signatures/stamps: ML bg removal (lazy), falling back to canvas knock-out.
 */
async function fileToPngBase64(
  file: File,
  opts: { removeBackground: boolean },
): Promise<string> {
  if (opts.removeBackground) {
    return removeBackgroundToPngBase64(file);
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  if (isPngMagic(buf) && !isIndexedPng(buf)) return bytesToBase64(buf);
  return rasterToPngBase64Fallback(file, { removeBackground: false });
}

function isIndexedPng(buf: Uint8Array): boolean {
  // IHDR color type at offset 25: 3 = indexed-color
  return buf.length >= 26 && buf[25] === 3;
}

function displayName(file: File, kind: ImageAssetKind): string {
  const raw = file.name.trim() || kind;
  return raw.replace(/\.(png|jpe?g|webp|gif|bmp|heic|heif|tiff?)$/i, "").trim() || kind;
}

export function assetDataUrl(asset: Pick<ImageAsset, "mimeType" | "dataBase64">): string {
  return `data:${asset.mimeType};base64,${asset.dataBase64}`;
}

function isImageAsset(value: unknown): value is ImageAsset {
  if (!value || typeof value !== "object") return false;
  const a = value as Partial<ImageAsset>;
  return (
    typeof a.id === "string" &&
    (a.kind === "signature" || a.kind === "stamp") &&
    typeof a.name === "string" &&
    a.mimeType === "image/png" &&
    typeof a.dataBase64 === "string" &&
    typeof a.addedAt === "number"
  );
}

async function listImageAssetsFromIdb(): Promise<ImageAsset[]> {
  try {
    const all = await runStore<ImageAsset[]>("readonly", (store) => store.getAll());
    return (all ?? []).filter(isImageAsset);
  } catch {
    return [];
  }
}

async function persistImageAssetToDisk(asset: ImageAsset): Promise<void> {
  await writeDiskRecord({
    prefix: IMAGE_DISK_PREFIX,
    id: asset.id,
    dataBase64: asset.dataBase64,
    name: asset.name,
    type: asset.mimeType,
    record: {
      id: asset.id,
      kind: asset.kind,
      name: asset.name,
      mimeType: asset.mimeType,
      addedAt: asset.addedAt,
    },
  });
}

async function listImageAssetsFromDisk(): Promise<ImageAsset[]> {
  const rows = await listDiskRecords(IMAGE_DISK_PREFIX);
  const assets: ImageAsset[] = [];
  for (const row of rows) {
    const kind = row.record.kind;
    const addedAt = row.record.addedAt;
    const name =
      typeof row.record.name === "string" && row.record.name
        ? row.record.name
        : row.name;
    if (kind !== "signature" && kind !== "stamp") continue;
    if (typeof addedAt !== "number") continue;
    assets.push({
      id: row.id,
      kind,
      name,
      mimeType: "image/png",
      dataBase64: row.dataBase64,
      addedAt,
    });
  }
  return assets;
}

/** One-time migrate legacy IndexedDB library onto disk when disk is empty. */
async function migrateImageAssetsIdbToDiskIfNeeded(): Promise<ImageAsset[]> {
  let disk = await listImageAssetsFromDisk();
  if (disk.length > 0) return disk;
  const legacy = await listImageAssetsFromIdb();
  if (legacy.length === 0) return [];
  for (const asset of legacy) {
    await persistImageAssetToDisk(asset);
  }
  // Disk is the only store on desktop now; drop the legacy copies so a later
  // "delete all" on disk cannot be resurrected from IndexedDB.
  try {
    await runReadwrite((store) => {
      for (const asset of legacy) store.delete(asset.id);
    });
  } catch {
    // ignore
  }
  disk = await listImageAssetsFromDisk();
  return disk;
}

export async function listImageAssets(kind: ImageAssetKind): Promise<ImageAsset[]> {
  if (isDiskStoreAvailable()) {
    const all = await migrateImageAssetsIdbToDiskIfNeeded();
    return all.filter((a) => a.kind === kind).sort((a, b) => b.addedAt - a.addedAt);
  }
  const all = await listImageAssetsFromIdb();
  return all.filter((a) => a.kind === kind).sort((a, b) => b.addedAt - a.addedAt);
}

/** Load one library asset by id (disk-first on desktop). */
export async function getImageAsset(id: string): Promise<ImageAsset | null> {
  if (!id) return null;
  if (isDiskStoreAvailable()) {
    // Read errors propagate: a locked file must not look like a deleted stamp.
    {
      const row = await readDiskRecord(IMAGE_DISK_PREFIX, id);
      if (row) {
        const kind = row.record.kind;
        const addedAt = row.record.addedAt;
        const name =
          typeof row.record.name === "string" && row.record.name
            ? row.record.name
            : row.name;
        if (
          (kind === "signature" || kind === "stamp") &&
          typeof addedAt === "number"
        ) {
          return {
            id,
            kind,
            name,
            mimeType: "image/png",
            dataBase64: row.dataBase64,
            addedAt,
          };
        }
      }
    }
  }
  try {
    const row = await runStore<ImageAsset | undefined>("readonly", (store) =>
      store.get(id),
    );
    return row && isImageAsset(row) ? row : null;
  } catch {
    return null;
  }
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
  // Signatures and stamps are usually photographed on paper — knock out the background.
  const removeBackground = kind === "signature" || kind === "stamp";

  for (const file of files) {
    if (!looksLikeImageFile(file)) {
      failures.push(file.name || "unknown file");
      continue;
    }
    try {
      const dataBase64 = await fileToPngBase64(file, { removeBackground });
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
        ? `Could not import: ${failures.join(", ")}. Try a JPG, JPEG, or PNG.`
        : "Only image files are allowed (JPG, JPEG, PNG, WebP, …).",
    );
  }

  if (isDiskStoreAvailable()) {
    for (const asset of prepared) {
      await persistImageAssetToDisk(asset);
    }
    return prepared;
  }

  await runReadwrite((store) => {
    for (const asset of prepared) {
      store.put(asset);
    }
  });

  return prepared;
}

export async function removeImageAsset(id: string): Promise<void> {
  if (isDiskStoreAvailable()) {
    await deleteDiskRecord(IMAGE_DISK_PREFIX, id);
    try {
      await runStore("readwrite", (store) => store.delete(id));
    } catch {
      // ignore IDB cleanup failures
    }
    return;
  }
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

/**
 * Placed-overlay image snapshots.
 *
 * A stamp/signature placed on a generated page keeps its own copy of the PNG so
 * deleting (or replacing) the library asset never blanks pages that already use
 * it. Keyed by asset id: the library never mutates an asset's bytes in place.
 */
const OVERLAY_IMAGE_DISK_PREFIX = "ovimg";
const overlayImageCache = new Map<string, string>();

export async function saveOverlayImageSnapshot(
  key: string,
  dataBase64: string,
): Promise<void> {
  if (!key || !dataBase64) return;
  if (overlayImageCache.get(key) === dataBase64) return;
  if (isDiskStoreAvailable()) {
    const existing = await readDiskRecord(OVERLAY_IMAGE_DISK_PREFIX, key);
    if (!existing || existing.dataBase64 !== dataBase64) {
      await writeDiskRecord({
        prefix: OVERLAY_IMAGE_DISK_PREFIX,
        id: key,
        dataBase64,
        name: `${key}.png`,
        type: "image/png",
        record: { kind: "overlay-image" },
      });
    }
  }
  overlayImageCache.set(key, dataBase64);
}

export async function getOverlayImageSnapshot(key: string): Promise<string | null> {
  if (!key) return null;
  const cached = overlayImageCache.get(key);
  if (cached) return cached;
  if (!isDiskStoreAvailable()) return null;
  const row = await readDiskRecord(OVERLAY_IMAGE_DISK_PREFIX, key);
  if (!row?.dataBase64) return null;
  overlayImageCache.set(key, row.dataBase64);
  return row.dataBase64;
}

/** Test helper. */
export function resetOverlayImageCacheForTests() {
  overlayImageCache.clear();
}
