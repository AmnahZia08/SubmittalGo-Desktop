/**
 * User-managed company document library.
 * Desktop: PDF bytes on disk under userData (reliable on Windows).
 * Browser: IndexedDB. Desktop migrates legacy IndexedDB docs to disk on first list.
 * Files over 1 MB are compressed toward that size on upload; if still over, they are stored as-is.
 */

import {
  deleteDiskRecord,
  isDiskStoreAvailable,
  listDiskRecords,
  readDiskRecord,
  writeDiskRecord,
} from "./desktop/diskRecordStore";
import { fileToBase64 } from "./desktop/bridge";
import { compressPdfUnderMaxBytes } from "./pdf/compressPdf";

const COMPANY_DISK_PREFIX = "cd";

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

async function listCompanyRecordsFromIdb(): Promise<CompanyDocumentRecord[]> {
  try {
    return (await runStore<CompanyDocumentRecord[]>("readonly", (store) =>
      store.getAll(),
    )) ?? [];
  } catch {
    return [];
  }
}

function metaFromDiskRow(row: {
  id: string;
  name: string;
  record: Record<string, unknown>;
}): CompanyDocument | null {
  const fileName =
    typeof row.record.fileName === "string" && row.record.fileName
      ? row.record.fileName
      : row.name;
  const label =
    typeof row.record.label === "string" && row.record.label
      ? row.record.label
      : formatCompanyDocumentLabel(fileName);
  const addedAt =
    typeof row.record.addedAt === "number" ? row.record.addedAt : Date.now();
  return { id: row.id, fileName, label, addedAt };
}

async function persistCompanyRecordToDisk(
  record: CompanyDocumentRecord,
): Promise<void> {
  const dataBase64 = await fileToBase64(record.file);
  await writeDiskRecord({
    prefix: COMPANY_DISK_PREFIX,
    id: record.id,
    dataBase64,
    name: record.fileName,
    type: "application/pdf",
    record: {
      id: record.id,
      fileName: record.fileName,
      label: record.label,
      addedAt: record.addedAt,
    },
  });
}

async function listCompanyMetaFromDisk(): Promise<CompanyDocument[]> {
  const rows = await listDiskRecords(COMPANY_DISK_PREFIX);
  const out: CompanyDocument[] = [];
  for (const row of rows) {
    const meta = metaFromDiskRow(row);
    if (meta) out.push(meta);
  }
  return out;
}

async function migrateCompanyDocsIdbToDiskIfNeeded(): Promise<CompanyDocument[]> {
  let disk = await listCompanyMetaFromDisk();
  if (disk.length > 0) return disk;
  const legacy = await listCompanyRecordsFromIdb();
  if (legacy.length === 0) return [];
  for (const row of legacy) {
    if (!row?.file) continue;
    const record: CompanyDocumentRecord = {
      id: row.id,
      fileName: row.fileName || "document.pdf",
      label: row.label || formatCompanyDocumentLabel(row.fileName || "document.pdf"),
      addedAt: row.addedAt || Date.now(),
      file: new File([row.file], row.fileName || "document.pdf", {
        type: "application/pdf",
        lastModified: row.addedAt || Date.now(),
      }),
    };
    await persistCompanyRecordToDisk(record);
  }
  // Disk is the only store on desktop now; drop legacy copies so documents the
  // user deletes later can never be resurrected from IndexedDB.
  for (const row of legacy) {
    try {
      await runStore("readwrite", (store) => store.delete(row.id));
    } catch {
      // ignore
    }
  }
  disk = await listCompanyMetaFromDisk();
  return disk;
}

export async function listCompanyDocuments(): Promise<CompanyDocument[]> {
  if (isDiskStoreAvailable()) {
    const rows = await migrateCompanyDocsIdbToDiskIfNeeded();
    return rows.sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
    );
  }
  const rows = await listCompanyRecordsFromIdb();
  return rows
    .map(toMeta)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
}

export async function loadCompanyDocument(id: string): Promise<File> {
  if (isDiskStoreAvailable()) {
    const row = await readDiskRecord(COMPANY_DISK_PREFIX, id);
    if (!row) throw new Error("Company document not found.");
    const fileName =
      typeof row.record.fileName === "string" && row.record.fileName
        ? row.record.fileName
        : row.name || "document.pdf";
    const addedAt =
      typeof row.record.addedAt === "number" ? row.record.addedAt : Date.now();
    const binary = atob(row.dataBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], fileName, {
      type: "application/pdf",
      lastModified: addedAt,
    });
  }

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

  if (isDiskStoreAvailable()) {
    const existing = await migrateCompanyDocsIdbToDiskIfNeeded();
    const byName = new Map(
      existing.map((row) => [row.fileName.toLowerCase(), row] as const),
    );
    const added: CompanyDocument[] = [];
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
      await persistCompanyRecordToDisk(record);
      byName.set(fileName.toLowerCase(), toMeta(record));
      added.push(toMeta(record));
    }
    return { added, skippedMessage };
  }

  const existing = await listCompanyRecordsFromIdb();
  const byName = new Map(
    existing.map((row) => [row.fileName.toLowerCase(), row] as const),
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
  if (isDiskStoreAvailable()) {
    await deleteDiskRecord(COMPANY_DISK_PREFIX, id);
    try {
      await runStore("readwrite", (store) => store.delete(id));
    } catch {
      // ignore
    }
    return;
  }
  await runStore("readwrite", (store) => store.delete(id));
}
