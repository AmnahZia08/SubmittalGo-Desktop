import { getDesktopApi, storedResultBytes } from "./desktop/bridge";

const DB_NAME = "submittal-maker";
const DB_VERSION = 1;
const STORE_NAME = "files";

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * In-memory cache of files this page has read or written (desktop), so the live
 * preview does not re-read every attachment from disk on each rebuild. Safe
 * because only this page writes these files while it is open; a full page load
 * starts with an empty cache. Bounded by total bytes (least recently used out).
 */
const FILE_CACHE_MAX_BYTES = 256 * 1024 * 1024;
const fileCache = new Map<string, File>();
let fileCacheBytes = 0;

function cacheGet(id: string): File | null {
  const hit = fileCache.get(id);
  if (!hit) return null;
  // Refresh LRU position.
  fileCache.delete(id);
  fileCache.set(id, hit);
  return hit;
}

function cacheDelete(id: string) {
  const prev = fileCache.get(id);
  if (!prev) return;
  fileCacheBytes -= prev.size;
  fileCache.delete(id);
}

function cacheSet(id: string, file: File) {
  cacheDelete(id);
  if (file.size > FILE_CACHE_MAX_BYTES / 2) return;
  fileCache.set(id, file);
  fileCacheBytes += file.size;
  for (const [oldId, old] of fileCache) {
    if (fileCacheBytes <= FILE_CACHE_MAX_BYTES) break;
    fileCache.delete(oldId);
    fileCacheBytes -= old.size;
  }
}

/** Test helper: drop the cached connection after IndexedDB.deleteDatabase. */
export function resetFileStoreForTests() {
  dbPromise = null;
  fileCache.clear();
  fileCacheBytes = 0;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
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
        const req = fn(store);
        let result: T;
        let settled = false;
        req.onsuccess = () => {
          result = req.result;
        };
        req.onerror = () => {
          settled = true;
          reject(req.error);
        };
        // Wait for commit so other tabs (pdf-edit → parent via BroadcastChannel)
        // never read a stale value after putFile resolves.
        tx.oncomplete = () => {
          if (!settled) resolve(result!);
        };
        tx.onerror = () => {
          settled = true;
          reject(tx.error);
        };
        tx.onabort = () => {
          settled = true;
          reject(tx.error ?? new Error("IndexedDB transaction aborted"));
        };
      }),
  );
}

async function putIdb(id: string, file: File) {
  await withStore("readwrite", (store) => store.put(file, id));
}

async function getIdb(id: string): Promise<File | null> {
  const res = await withStore<File | undefined>("readonly", (store) => store.get(id));
  return res ?? null;
}

async function deleteIdb(id: string) {
  await withStore("readwrite", (store) => store.delete(id));
}

export type StoredFile = {
  id: string;
  file: File;
};

/**
 * Persist a PDF/blob. On Electron, disk under userData is the only store (the
 * main process writes atomically and retries Windows file locks). Browser builds
 * use IndexedDB.
 */
export async function putFile(id: string, file: File) {
  const desktop = getDesktopApi();
  if (desktop) {
    // Raw bytes over IPC — no base64 encoding on the UI thread.
    const data = new Uint8Array(await file.arrayBuffer());
    const name = file.name || `${id}.pdf`;
    const type = file.type || "application/pdf";
    cacheDelete(id);
    const written = await desktop.writeStoredFile({ id, data, name, type });
    if (!written.ok) {
      throw new Error(written.message || "Failed to save file to disk.");
    }
    // Cache the caller's own File when it already has a name/type, so a later
    // getFile returns the same instance (no duplicate object with equal bytes
    // that makes thumbnails and previews re-parse the PDF).
    cacheSet(
      id,
      file.name && file.type ? file : new File([data], name, { type, lastModified: Date.now() }),
    );
    return;
  }
  await putIdb(id, file);
}

/** Thrown when a stored file exists but could not be read (not the same as missing). */
export class StoredFileReadError extends Error {
  constructor(id: string, message?: string) {
    super(message || `Could not read stored file "${id}".`);
    this.name = "StoredFileReadError";
  }
}

/**
 * Read a stored file.
 * Desktop: disk. Returns null only when the file truly does not exist (after a
 * one-time look in legacy IndexedDB, migrating any hit to disk). A read failure
 * (locked/unreadable file) throws StoredFileReadError so callers never treat a
 * transient error as "deleted".
 */
export async function getFile(id: string): Promise<File | null> {
  const desktop = getDesktopApi();
  if (desktop) {
    const cached = cacheGet(id);
    if (cached) return cached;
    let lastMessage: string | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const stored = await desktop.readStoredFile({ id });
      const bytes = stored.ok ? storedResultBytes(stored) : null;
      if (bytes) {
        const file = new File([bytes], stored.name || `${id}.pdf`, {
          type: stored.type || "application/pdf",
          lastModified: Date.now(),
        });
        cacheSet(id, file);
        return file;
      }
      if (stored.missing) {
        return migrateLegacyIdbFile(id);
      }
      lastMessage = stored.message;
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
    throw new StoredFileReadError(id, lastMessage);
  }
  try {
    return await getIdb(id);
  } catch {
    return null;
  }
}

/** Pre-0.1.3 desktop builds kept files in IndexedDB only — move them to disk once. */
async function migrateLegacyIdbFile(id: string): Promise<File | null> {
  let legacy: File | null = null;
  try {
    legacy = await getIdb(id);
  } catch {
    return null;
  }
  if (!legacy) return null;
  try {
    await putFile(id, legacy);
    await deleteIdb(id).catch(() => undefined);
  } catch {
    // Keep serving the legacy copy; migration retries next read.
  }
  return legacy;
}

/** Retry get for reads right after a put (IndexedDB races in the browser build). */
export async function getFileRetry(
  id: string,
  attempts = 6,
  delayMs = 40,
): Promise<File | null> {
  for (let i = 0; i < attempts; i++) {
    const file = await getFile(id);
    if (file) return file;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  return null;
}

export async function deleteFile(id: string) {
  const desktop = getDesktopApi();
  if (desktop) {
    cacheDelete(id);
    const res = await desktop.deleteStoredFile({ id });
    if (!res.ok) throw new Error(res.message || "Failed to delete stored file.");
  }
  try {
    await deleteIdb(id);
  } catch {
    // ignore missing IDB
  }
}

export async function listFileKeys(): Promise<string[]> {
  const keys = new Set<string>();
  const desktop = getDesktopApi();
  if (desktop) {
    try {
      const listed = await desktop.listStoredFileIds();
      if (listed.ok) {
        for (const id of listed.ids) keys.add(id);
      }
    } catch {
      // ignore
    }
  }
  try {
    const idbKeys = await withStore<IDBValidKey[]>("readonly", (store) =>
      store.getAllKeys(),
    );
    for (const key of idbKeys ?? []) {
      if (typeof key === "string") keys.add(key);
    }
  } catch {
    // ignore
  }
  return [...keys];
}

export async function deleteFileKeys(ids: string[]) {
  if (ids.length === 0) return;
  await Promise.all(ids.map((id) => deleteFile(id)));
}
