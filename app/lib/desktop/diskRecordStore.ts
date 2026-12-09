/**
 * Namespaced helpers on top of Electron userData blob storage.
 * Used for stamps/signatures and company docs so Windows avoids flaky IndexedDB.
 */
import { base64ToBytes, bytesToBase64, getDesktopApi, storedResultBytes } from "./bridge";

export function isDiskStoreAvailable(): boolean {
  return Boolean(getDesktopApi());
}

export function diskRecordId(prefix: string, id: string): string {
  return `${prefix}.${id}`;
}

export function parseDiskRecordId(
  prefix: string,
  storedId: string,
): string | null {
  const head = `${prefix}.`;
  if (!storedId.startsWith(head)) return null;
  const id = storedId.slice(head.length);
  return id || null;
}

export type DiskRecordRow = {
  /** Raw bytes as stored. */
  data: Uint8Array<ArrayBuffer>;
  /** Base64 of `data`, computed on first access (use only for small items). */
  readonly dataBase64: string;
  name: string;
  type: string;
  record: Record<string, unknown>;
};

function makeRow(
  data: Uint8Array<ArrayBuffer>,
  name: string,
  type: string,
  record: Record<string, unknown>,
): DiskRecordRow {
  let base64: string | null = null;
  return {
    data,
    get dataBase64() {
      if (base64 == null) base64 = bytesToBase64(data);
      return base64;
    },
    name,
    type,
    record,
  };
}

export async function writeDiskRecord(opts: {
  prefix: string;
  id: string;
  /** Raw bytes (preferred — sent over IPC without base64). */
  data?: Uint8Array;
  /** Base64 payload for small items already held as base64 (stamp PNGs). */
  dataBase64?: string;
  name: string;
  type: string;
  record: Record<string, unknown>;
}): Promise<void> {
  const desktop = getDesktopApi();
  if (!desktop) {
    throw new Error("Disk storage is only available in the desktop app.");
  }
  const data =
    opts.data ?? (typeof opts.dataBase64 === "string" ? base64ToBytes(opts.dataBase64) : null);
  if (!data) throw new Error("Missing data for disk storage.");
  const written = await desktop.writeStoredFile({
    id: diskRecordId(opts.prefix, opts.id),
    data,
    name: opts.name,
    type: opts.type,
    record: opts.record,
  });
  if (!written.ok) {
    throw new Error(written.message || "Failed to write to disk storage.");
  }
}

export async function readDiskRecord(
  prefix: string,
  id: string,
): Promise<DiskRecordRow | null> {
  const desktop = getDesktopApi();
  if (!desktop) return null;
  const storedId = diskRecordId(prefix, id);
  let stored = await desktop.readStoredFile({ id: storedId });
  // A locked/unreadable record is not "missing": retry, then fail loudly so callers
  // never drop a stamp/document because of a transient Windows file lock.
  for (let attempt = 0; !stored.ok && !stored.missing && attempt < 2; attempt++) {
    await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    stored = await desktop.readStoredFile({ id: storedId });
  }
  if (!stored.ok) {
    if (stored.missing) return null;
    throw new Error(stored.message || `Could not read "${storedId}" from disk storage.`);
  }
  const data = storedResultBytes(stored);
  if (!data) return null;
  return makeRow(
    data,
    stored.name || id,
    stored.type || "application/octet-stream",
    stored.record && typeof stored.record === "object" ? stored.record : {},
  );
}

export async function deleteDiskRecord(
  prefix: string,
  id: string,
): Promise<void> {
  const desktop = getDesktopApi();
  if (!desktop) return;
  const res = await desktop.deleteStoredFile({ id: diskRecordId(prefix, id) });
  if (!res.ok) throw new Error(res.message || "Failed to delete from disk storage.");
}

export type DiskRecordMeta = {
  id: string;
  name: string;
  type: string;
  record: Record<string, unknown>;
  size: number;
};

/**
 * Metadata of every record under `prefix`, without reading the bytes. Use for
 * lists of large items (company PDFs); load bytes only when one is opened.
 */
export async function listDiskRecordMeta(prefix: string): Promise<DiskRecordMeta[]> {
  const desktop = getDesktopApi();
  if (!desktop) return [];
  if (desktop.listStoredFiles) {
    const listed = await desktop.listStoredFiles({ prefix });
    if (!listed.ok) {
      throw new Error(listed.message || "Failed to list disk storage.");
    }
    const out: DiskRecordMeta[] = [];
    for (const file of listed.files) {
      const id = parseDiskRecordId(prefix, file.id);
      if (!id) continue;
      out.push({ id, name: file.name, type: file.type, record: file.record ?? {}, size: file.size });
    }
    return out;
  }
  // Older main process: fall back to reading each record.
  const rows = await listDiskRecords(prefix);
  return rows.map(({ id, name, type, record, data }) => ({
    id,
    name,
    type,
    record,
    size: data.byteLength,
  }));
}

/** Every record under `prefix` including bytes (small items only, e.g. stamps). */
export async function listDiskRecords(
  prefix: string,
): Promise<Array<DiskRecordRow & { id: string }>> {
  const desktop = getDesktopApi();
  if (!desktop) return [];
  let ids: string[];
  if (desktop.listStoredFiles) {
    const listed = await desktop.listStoredFiles({ prefix });
    if (!listed.ok) throw new Error(listed.message || "Failed to list disk storage.");
    ids = listed.files.map((f) => f.id);
  } else {
    const listed = await desktop.listStoredFileIds();
    if (!listed.ok) throw new Error(listed.message || "Failed to list disk storage.");
    ids = listed.ids;
  }
  const out: Array<DiskRecordRow & { id: string }> = [];
  for (const storedId of ids) {
    const id = parseDiskRecordId(prefix, storedId);
    if (!id) continue;
    const row = await readDiskRecord(prefix, id);
    if (!row) continue;
    out.push(Object.assign(row, { id }));
  }
  return out;
}

/**
 * Prefix for small JSON/text metadata written by 0.1.4 (overlay layer, staged flag).
 * New builds keep JSON state in app/lib/durableState.ts; these helpers remain for
 * migrating that legacy data.
 */
export const META_DISK_PREFIX = "meta";

export function utf8ToBase64(text: string): string {
  return btoa(unescape(encodeURIComponent(text)));
}

export function base64ToUtf8(dataBase64: string): string {
  return decodeURIComponent(escape(atob(dataBase64)));
}

export async function writeJsonDiskRecord(
  id: string,
  json: string,
): Promise<void> {
  await writeDiskRecord({
    prefix: META_DISK_PREFIX,
    id,
    dataBase64: utf8ToBase64(json),
    name: `${id}.json`,
    type: "application/json",
    record: { kind: "json-meta" },
  });
}

export async function readJsonDiskRecord(id: string): Promise<string | null> {
  const row = await readDiskRecord(META_DISK_PREFIX, id);
  if (!row) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(row.data);
  } catch {
    return null;
  }
}

export async function deleteJsonDiskRecord(id: string): Promise<void> {
  await deleteDiskRecord(META_DISK_PREFIX, id);
}
