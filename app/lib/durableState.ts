/**
 * Durable key/value app state (JSON strings).
 *
 * Desktop: stored by the Electron main process under userData/state, so it does
 * not depend on the page origin (localStorage is keyed to http://127.0.0.1:<port>
 * and silently "empties" whenever the server lands on a different port).
 * Legacy localStorage / sessionStorage values are migrated on first read.
 *
 * Browser / tests without the desktop bridge: localStorage.
 */
import { getDesktopApi } from "./desktop/bridge";

type StateBridge = {
  getState: (key: string) => string | null;
  setState: (key: string, value: string) => Promise<{ ok: boolean; message?: string }>;
  removeState: (key: string) => Promise<{ ok: boolean; message?: string }>;
};

function stateBridge(): StateBridge | null {
  const desktop = getDesktopApi();
  if (desktop?.getState && desktop.setState && desktop.removeState) {
    return desktop as unknown as StateBridge;
  }
  return null;
}

export function isDurableStateOnDisk(): boolean {
  return stateBridge() != null;
}

function readLegacy(key: string): string | null {
  try {
    const local = localStorage.getItem(key);
    if (local != null) return local;
    const session = sessionStorage.getItem(key);
    if (session != null) return session;
  } catch {
    // storage unavailable
  }
  return null;
}

function clearLegacy(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/** Synchronous read. Returns null when the key has never been written. */
export function readState(key: string): string | null {
  const bridge = stateBridge();
  if (bridge) {
    const value = bridge.getState(key);
    if (value != null) return value;
    const legacy = readLegacy(key);
    if (legacy != null) {
      // One-time migration from the origin-bound store.
      void bridge.setState(key, legacy).then((res) => {
        if (res.ok) clearLegacy(key);
      });
      return legacy;
    }
    return null;
  }
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Make sure a legacy browser-storage value (if any) has been moved into the
 * desktop store before anything relies on the desktop store being complete.
 */
export async function ensureStateMigrated(key: string): Promise<void> {
  const bridge = stateBridge();
  if (!bridge || bridge.getState(key) != null) return;
  const legacy = readLegacy(key);
  if (legacy == null) return;
  const res = await bridge.setState(key, legacy);
  if (!res.ok) throw new Error(res.message || `Could not migrate ${key}.`);
  clearLegacy(key);
}

/** Persist a value. Resolves once it is durable; rejects when it could not be saved. */
export async function writeState(key: string, value: string): Promise<void> {
  const bridge = stateBridge();
  if (bridge) {
    const res = await bridge.setState(key, value);
    if (!res.ok) throw new Error(res.message || `Could not save ${key}.`);
    clearLegacy(key);
    return;
  }
  localStorage.setItem(key, value);
}

export async function removeState(key: string): Promise<void> {
  const bridge = stateBridge();
  // Clear legacy copies too, or readState would migrate them back.
  clearLegacy(key);
  if (bridge) {
    const res = await bridge.removeState(key);
    if (!res.ok) throw new Error(res.message || `Could not remove ${key}.`);
  }
}

/** Fire-and-forget write for UI state effects; failures are logged, not thrown. */
export function writeStateSoon(key: string, value: string): void {
  writeState(key, value).catch((err) => {
    console.error(`[durableState] failed to save ${key}`, err);
  });
}
