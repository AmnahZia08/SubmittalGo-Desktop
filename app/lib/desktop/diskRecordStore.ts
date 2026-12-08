/**
 * Namespaced helpers on top of Electron userData blob storage.
 * Used for stamps/signatures and company docs so Windows avoids flaky IndexedDB.
 */
import { getDesktopApi } from "./bridge";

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

export async function writeDiskRecord(opts: {
  prefix: string;
  id: string;
  dataBase64: string;
  name: string;
  type: string;
  record: Record<string, unknown>;
}): Promise<void> {
  const desktop = getDesktopApi();
  if (!desktop) {
    throw new Error("Disk storage is only available in the desktop app.");
  }
  const written = await desktop.writeStoredFile({
    id: diskRecordId(opts.prefix, opts.id),
    dataBase64: opts.dataBase64,
    name: opts.name,
    type: opts.type,
    record: opts.record,
  });
  if (!written.ok) {
    throw new Error(written.message || "Failed to write to disk storage.");
  }
}

export async function readDiskRecord(prefix: string, id: string): Promise<{
  dataBase64: string;
  name: string;
  type: string;
  record: Record<string, unknown>;
} | null> {
  const desktop = getDesktopApi();
  if (!desktop) return null;
  const stored = await desktop.readStoredFile({ id: diskRecordId(prefix, id) });
  if (!stored.ok || !stored.dataBase64) return null;
  return {
    dataBase64: stored.dataBase64,
    name: stored.name || id,
    type: stored.type || "application/octet-stream",
    record:
      stored.record && typeof stored.record === "object" ? stored.record : {},
  };
}

export async function deleteDiskRecord(
  prefix: string,
  id: string,
): Promise<void> {
  const desktop = getDesktopApi();
  if (!desktop) return;
  await desktop.deleteStoredFile({ id: diskRecordId(prefix, id) });
}

export async function listDiskRecords(prefix: string): Promise<
  Array<{
    id: string;
    dataBase64: string;
    name: string;
    type: string;
    record: Record<string, unknown>;
  }>
> {
  const desktop = getDesktopApi();
  if (!desktop) return [];
  const listed = await desktop.listStoredFileIds();
  if (!listed.ok) {
    throw new Error(listed.message || "Failed to list disk storage.");
  }
  const out: Array<{
    id: string;
    dataBase64: string;
    name: string;
    type: string;
    record: Record<string, unknown>;
  }> = [];
  for (const storedId of listed.ids) {
    const id = parseDiskRecordId(prefix, storedId);
    if (!id) continue;
    const row = await readDiskRecord(prefix, id);
    if (!row) continue;
    out.push({ id, ...row });
  }
  return out;
}

/** Prefix for small JSON/text metadata (overlay layer, staged flag, …). */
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
  if (!row?.dataBase64) return null;
  try {
    return base64ToUtf8(row.dataBase64);
  } catch {
    return null;
  }
}

export async function deleteJsonDiskRecord(id: string): Promise<void> {
  await deleteDiskRecord(META_DISK_PREFIX, id);
}
