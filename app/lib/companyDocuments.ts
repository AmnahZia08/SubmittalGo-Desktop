/**
 * User-managed company document library.
 * PDFs are stored in IndexedDB on this device and survive app updates.
 * Files over 1 MB are compressed toward that size on upload; if still over, they are stored as-is.
 */

import { compressPdfUnderMaxBytes } from "./pdf/compressPdf";

const DB_NAME = "submittal-company-docs";
const DB_VERSION = 1;
const STORE_NAME = "documents";

/** Soft target for each company-document PDF; larger files are compressed toward this. */
export const MAX_COMPANY_DOCUMENT_BYTES = 1 * 1024 * 1024;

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

let dbPromise: Promise<IDBDatabase> | null = null;

/** Test helper: drop the cached connection after IndexedDB.deleteDatabase. */
export function resetCompanyDocumentsForTests() {
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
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

function runStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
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
        const req = run(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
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

export function isPdfFile(file: File | Blob): boolean {
  if (file.type === "application/pdf") return true;
  const name = "name" in file && typeof file.name === "string" ? file.name : "";
  return name.toLowerCase().endsWith(".pdf");
}

export function isWithinCompanyDocumentSizeLimit(file: File): boolean {
  return file.size <= MAX_COMPANY_DOCUMENT_BYTES;
}

/**
 * Compress toward the soft 1 MB target when over it.
 * Always returns a PDF to store — even if still over the target.
 */
export async function prepareCompanyDocumentFile(file: File): Promise<File> {
  if (file.size <= MAX_COMPANY_DOCUMENT_BYTES) return file;
  const { file: compressed } = await compressPdfUnderMaxBytes(
    file,
    MAX_COMPANY_DOCUMENT_BYTES,
  );
  return compressed.size < file.size ? compressed : file;
}

/** Filter uploads to valid PDFs. Throws only when nothing is usable. */
export function validateCompanyDocumentFiles(files: File[]): {
  accepted: File[];
  skippedMessage: string | null;
} {
  if (files.length === 0) {
    throw new Error("No files selected.");
  }

  const rejected: string[] = [];
  const accepted: File[] = [];

  for (const file of files) {
    const name = file.name.trim() || "document.pdf";
    if (!isPdfFile(file)) {
      rejected.push(`${name} (not a PDF)`);
      continue;
    }
    accepted.push(file);
  }

  if (accepted.length === 0) {
    throw new Error(
      rejected.length > 0
        ? `Could not add: ${rejected.join(", ")}. Only PDF files are allowed.`
        : "Only PDF files are allowed.",
    );
  }

  return {
    accepted,
    skippedMessage:
      rejected.length > 0
        ? `Skipped: ${rejected.join(", ")}. Only PDF files are allowed.`
        : null,
  };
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
 * Files over 1 MB are compressed toward that size; if still over, they are stored anyway.
 * Same filename (case-insensitive) replaces the existing entry.
 */
export async function addCompanyDocuments(files: File[]): Promise<{
  added: CompanyDocument[];
  skippedMessage: string | null;
}> {
  const { accepted: pdfs, skippedMessage } = validateCompanyDocumentFiles(files);

  const prepared: File[] = [];
  for (const file of pdfs) {
    prepared.push(await prepareCompanyDocumentFile(file));
  }

  const existing = await runStore<CompanyDocumentRecord[]>("readonly", (store) => store.getAll());
  const byName = new Map(
    (existing ?? []).map((row) => [row.fileName.toLowerCase(), row] as const),
  );

  const added: CompanyDocument[] = [];
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    for (const file of prepared) {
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

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { added, skippedMessage };
}

export async function removeCompanyDocument(id: string): Promise<void> {
  await runStore("readwrite", (store) => store.delete(id));
}
