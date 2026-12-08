import {
  base64ToFile,
  fileToBase64,
  getDesktopApi,
} from "./desktop/bridge";

const DB_NAME = "submittal-maker";
const DB_VERSION = 1;
const STORE_NAME = "files";

let dbPromise: Promise<IDBDatabase> | null = null;

/** Test helper: drop the cached connection after IndexedDB.deleteDatabase. */
export function resetFileStoreForTests() {
  dbPromise = null;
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
 * Persist a PDF/blob. On Electron, writes disk under userData first (required),
 * then best-effort IndexedDB. Browser builds use IndexedDB only.
 */
export async function putFile(id: string, file: File) {
  const desktop = getDesktopApi();
  if (desktop) {
    const dataBase64 = await fileToBase64(file);
    const written = await desktop.writeStoredFile({
      id,
      dataBase64,
      name: file.name || `${id}.pdf`,
      type: file.type || "application/pdf",
    });
    if (!written.ok) {
      throw new Error(written.message || "Failed to save file to disk.");
    }
    try {
      await putIdb(id, file);
    } catch {
      // Disk is source of truth on desktop; IndexedDB is optional cache.
    }
    return;
  }
  await putIdb(id, file);
}

/** Read a stored file. Desktop prefers disk, then IndexedDB fallback. */
export async function getFile(id: string): Promise<File | null> {
  const desktop = getDesktopApi();
  if (desktop) {
    try {
      const stored = await desktop.readStoredFile({ id });
      if (stored.ok && stored.dataBase64) {
        return base64ToFile(
          stored.dataBase64,
          stored.name || `${id}.pdf`,
          stored.type || "application/pdf",
        );
      }
    } catch {
      // Fall through to IndexedDB.
    }
  }
  try {
    return await getIdb(id);
  } catch {
    return null;
  }
}

/** Retry get for reads right after a put (IndexedDB races; disk is usually immediate). */
export async function getFileRetry(
  id: string,
  attempts = 6,
  delayMs = 40,
): Promise<File | null> {
  const desktop = getDesktopApi();
  // Disk-backed reads should succeed on the first try; keep a couple of retries
  // for transient FS locks on Windows.
  const tries = desktop ? Math.max(attempts, 8) : attempts;
  const delay = desktop ? Math.max(delayMs, 50) : delayMs;
  for (let i = 0; i < tries; i++) {
    const file = await getFile(id);
    if (file) return file;
    if (i < tries - 1) {
      await new Promise((r) => window.setTimeout(r, delay * (i + 1)));
    }
  }
  return null;
}

export async function deleteFile(id: string) {
  const desktop = getDesktopApi();
  if (desktop) {
    try {
      await desktop.deleteStoredFile({ id });
    } catch {
      // continue to IndexedDB cleanup
    }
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
