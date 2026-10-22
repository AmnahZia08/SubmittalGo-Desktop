/**
 * User-managed company document library.
 * PDFs are stored in IndexedDB on this device and survive app updates.
 */

const DB_NAME = "submittal-company-docs";
const DB_VERSION = 1;
const STORE_NAME = "documents";

export type CompanyDocument = {
  id: string;
  /** Original filename, e.g. "Trade-License.pdf". */
  fileName: string;
  /** Display label derived from the filename. */
  label: string;
  addedAt: number;
};

type CompanyDocumentRecord = CompanyDocument & {
  file: File;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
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

/** Turn `Trade-License.pdf` into a readable dropdown label. */
export function formatCompanyDocumentLabel(fileName: string): string {
  const base = fileName.replace(/\.pdf$/i, "").trim();
  return base
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function toMeta(record: CompanyDocumentRecord): CompanyDocument {
  return {
    id: record.id,
    fileName: record.fileName,
    label: record.label,
    addedAt: record.addedAt,
  };
}

export function isPdfFile(file: File): boolean {
  if (file.type === "application/pdf") return true;
  return file.name.toLowerCase().endsWith(".pdf");
}

export async function listCompanyDocuments(): Promise<CompanyDocument[]> {
  const rows = await runStore<CompanyDocumentRecord[]>("readonly", (store) => store.getAll());
  return (rows ?? [])
    .map(toMeta)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
}

export async function loadCompanyDocument(id: string): Promise<File> {
  const row = await runStore<CompanyDocumentRecord | undefined>("readonly", (store) =>
    store.get(id),
  );
  if (!row?.file) throw new Error("Company document not found.");
  // Re-wrap so name/MIME survive IndexedDB round-trips across browsers.
  return new File([row.file], row.fileName || "document.pdf", {
    type: "application/pdf",
    lastModified: row.addedAt || Date.now(),
  });
}

export async function loadCompanyDocuments(ids: string[]): Promise<File[]> {
  const files: File[] = [];
  for (const id of ids) {
    files.push(await loadCompanyDocument(id));
  }
  return files;
}

/**
 * Add one or more PDFs to the library.
 * Same filename (case-insensitive) replaces the existing entry.
 */
export async function addCompanyDocuments(files: File[]): Promise<CompanyDocument[]> {
  const pdfs = files.filter(isPdfFile);
  if (pdfs.length === 0) return [];

  const existing = await runStore<CompanyDocumentRecord[]>("readonly", (store) => store.getAll());
  const byName = new Map(
    (existing ?? []).map((row) => [row.fileName.toLowerCase(), row] as const),
  );

  const added: CompanyDocument[] = [];
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    for (const file of pdfs) {
      const fileName = file.name.trim() || "document.pdf";
      const prior = byName.get(fileName.toLowerCase());
      const id = prior?.id ?? crypto.randomUUID();
      const record: CompanyDocumentRecord = {
        id,
        fileName,
        label: formatCompanyDocumentLabel(fileName),
        addedAt: Date.now(),
        file: new File([file], fileName, {
          type: "application/pdf",
          lastModified: file.lastModified || Date.now(),
        }),
      };
      store.put(record);
      byName.set(fileName.toLowerCase(), record);
      added.push(toMeta(record));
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

  return added;
}

export async function removeCompanyDocument(id: string): Promise<void> {
  await runStore("readwrite", (store) => store.delete(id));
}
