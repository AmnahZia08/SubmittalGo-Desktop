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

export type StoredFile = {
  id: string;
  file: File;
};

export async function putFile(id: string, file: File) {
  await withStore("readwrite", (store) => store.put(file, id));
}

export async function getFile(id: string): Promise<File | null> {
  const res = await withStore<File | undefined>("readonly", (store) => store.get(id));
  return res ?? null;
}

/** Retry get for cross-tab reads right after a sibling tab's putFile. */
export async function getFileRetry(
  id: string,
  attempts = 6,
  delayMs = 40,
): Promise<File | null> {
  for (let i = 0; i < attempts; i++) {
    const file = await getFile(id);
    if (file) return file;
    if (i < attempts - 1) {
      await new Promise((r) => window.setTimeout(r, delayMs * (i + 1)));
    }
  }
  return null;
}

export async function deleteFile(id: string) {
  await withStore("readwrite", (store) => store.delete(id));
}

export async function listFileKeys(): Promise<string[]> {
  const keys = await withStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
  return (keys ?? []).filter((key): key is string => typeof key === "string");
}

export async function deleteFileKeys(ids: string[]) {
  if (ids.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    for (const id of ids) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
