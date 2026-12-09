import { bytesToBase64 } from "@/app/lib/desktop/bridge";
import { createRequire } from "node:module";
import path from "node:path";
import { vi } from "vitest";

const nodeRequire = createRequire(import.meta.url);
const { findOrphanedStoredFiles } = nodeRequire(
  path.resolve(__dirname, "../../electron/cleanup.cjs"),
) as { findOrphanedStoredFiles: (ids: string[], state: Record<string, string>) => string[] };
import type { DesktopApi } from "@/app/lib/desktop/bridge";

export type DiskRow = {
  dataBase64: string;
  name: string;
  type: string;
  record?: Record<string, unknown>;
};

/**
 * In-memory stand-in for the Electron preload bridge: a disk blob store, the
 * durable state store, and switches to simulate Windows file locks.
 */
export function installDesktopMock(opts?: {
  disk?: Map<string, DiskRow>;
  state?: Map<string, string>;
}) {
  const disk = opts?.disk ?? new Map<string, DiskRow>();
  const state = opts?.state ?? new Map<string, string>();
  /** Ids whose next N reads fail like a locked file (not missing). */
  const failReads = new Map<string, number>();

  const api: DesktopApi = {
    isDesktop: true,
    getUserDataPath: vi.fn(async () => "/tmp"),
    getState: vi.fn((key: string) => (state.has(key) ? state.get(key)! : null)),
    setState: vi.fn(async (key: string, value: string) => {
      state.set(key, value);
      return { ok: true };
    }),
    removeState: vi.fn(async (key: string) => {
      state.delete(key);
      return { ok: true };
    }),
    writeStoredFile: vi.fn(async ({ id, data, dataBase64: legacy, name, type, record }) => {
      const dataBase64 = legacy ?? bytesToBase64(data!);
      disk.set(id, {
        dataBase64,
        name: name || id,
        type: type || "application/octet-stream",
        record,
      });
      return { ok: true };
    }),
    readStoredFile: vi.fn(async ({ id }) => {
      const failures = failReads.get(id) ?? 0;
      if (failures > 0) {
        failReads.set(id, failures - 1);
        return { ok: false, message: "EBUSY: resource busy or locked" };
      }
      const hit = disk.get(id);
      if (!hit) return { ok: false, missing: true };
      return { ok: true, ...hit };
    }),
    deleteStoredFile: vi.fn(async ({ id }) => {
      disk.delete(id);
      return { ok: true };
    }),
    listStoredFileIds: vi.fn(async () => ({ ok: true, ids: [...disk.keys()] })),
    // Same rules as the main process (age guard not simulated).
    cleanupStoredFiles: vi.fn(async () => {
      const deleted: string[] = findOrphanedStoredFiles([...disk.keys()], Object.fromEntries(state));
      for (const id of deleted) disk.delete(id);
      return { ok: true, deleted };
    }),
    listStoredFiles: vi.fn(async ({ prefix }: { prefix: string }) => ({
      ok: true,
      files: [...disk.entries()]
        .filter(([id]) => id.startsWith(`${prefix}.`))
        .map(([id, row]) => ({
          id,
          name: row.name,
          type: row.type,
          record: row.record ?? {},
          size: atob(row.dataBase64).length,
        })),
    })),
    openPdf: vi.fn(),
    savePdf: vi.fn(),
    listSystemFonts: vi.fn(),
    readFontFile: vi.fn(),
    openFont: vi.fn(),
    openExternal: vi.fn(),
    showItemInFolder: vi.fn(),
    closeWindow: vi.fn(),
  };
  window.submittalDesktop = api;
  return {
    api,
    disk,
    state,
    failNextReads(id: string, times: number) {
      failReads.set(id, times);
    },
    uninstall() {
      delete window.submittalDesktop;
    },
  };
}
