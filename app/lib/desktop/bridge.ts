/**
 * Typed bridge to Electron desktop APIs (no-ops / null in plain browser).
 */

export type DesktopPdfFile = {
  path: string;
  name: string;
  dataBase64: string;
};

export type DesktopApi = {
  isDesktop: true;
  getUserDataPath: () => Promise<string>;
  /**
   * Durable JSON app state under userData/state (origin-independent).
   * Reads are synchronous from a per-page snapshot; writes persist in order.
   * Optional so older preloads / test doubles fall back to localStorage.
   */
  getState?: (key: string) => string | null;
  setState?: (key: string, value: string) => Promise<{ ok: boolean; message?: string }>;
  removeState?: (key: string) => Promise<{ ok: boolean; message?: string }>;
  /**
   * Disk-backed blob store under userData. Bytes cross IPC as raw binary
   * (`data`); `dataBase64` is only accepted for compatibility.
   */
  writeStoredFile: (payload: {
    id: string;
    data?: Uint8Array;
    dataBase64?: string;
    name?: string;
    type?: string;
    /** Optional JSON metadata persisted next to the blob (stamps, company docs, …). */
    record?: Record<string, unknown>;
  }) => Promise<{ ok: boolean; message?: string }>;
  readStoredFile: (payload: {
    id: string;
  }) => Promise<{
    ok: boolean;
    missing?: boolean;
    /** Raw bytes (current main process). */
    data?: Uint8Array;
    /** Legacy base64 payload (older main process / test doubles). */
    dataBase64?: string;
    name?: string;
    type?: string;
    record?: Record<string, unknown>;
    message?: string;
  }>;
  deleteStoredFile: (payload: {
    id: string;
  }) => Promise<{ ok: boolean; message?: string }>;
  listStoredFileIds: () => Promise<{ ok: boolean; ids: string[]; message?: string }>;
  /** Delete stored files nothing refers to (see electron/cleanup.cjs). */
  cleanupStoredFiles?: (payload: {
    reason: "startup" | "new-submittal";
  }) => Promise<{ ok: boolean; deleted: string[]; message?: string }>;
  /** Metadata only (no bytes) for ids starting with `${prefix}.`. */
  listStoredFiles?: (payload: { prefix: string }) => Promise<{
    ok: boolean;
    files: Array<{
      id: string;
      name: string;
      type: string;
      record: Record<string, unknown>;
      size: number;
    }>;
    message?: string;
  }>;
  openPdf: () => Promise<{ ok: boolean; files: DesktopPdfFile[] }>;
  savePdf: (payload: {
    dataBase64: string;
    defaultName?: string;
  }) => Promise<{ ok: boolean; canceled?: boolean; path?: string; message?: string }>;
  listSystemFonts: () => Promise<{ ok: boolean; fonts: string[]; message?: string }>;
  readFontFile: (
    fontPath: string,
  ) => Promise<{ ok: boolean; dataBase64?: string; name?: string; message?: string }>;
  openFont: () => Promise<{
    ok: boolean;
    path?: string;
    name?: string;
    dataBase64?: string;
    message?: string;
  }>;
  openExternal: (url: string) => Promise<{ ok: boolean }>;
  showItemInFolder: (filePath: string) => Promise<{ ok: boolean }>;
  /** Closes this BrowserWindow when it is a child edit window. */
  closeWindow: () => Promise<{ ok: boolean }>;
  /** Native confirm dialog showing the app icon. */
  confirm?: (payload: {
    title?: string;
    message: string;
    detail?: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }) => Promise<{ ok: boolean; confirmed: boolean }>;
};

declare global {
  interface Window {
    submittalDesktop?: DesktopApi;
  }
}

export function getDesktopApi(): DesktopApi | null {
  if (typeof window === "undefined") return null;
  return window.submittalDesktop ?? null;
}

export function isDesktopApp(): boolean {
  return Boolean(getDesktopApi()?.isDesktop);
}

export function base64ToFile(dataBase64: string, name: string, type = "application/pdf"): File {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type, lastModified: Date.now() });
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Base64 → bytes (small payloads only, e.g. stamp PNGs). */
export function base64ToBytes(dataBase64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Bytes → base64 (small payloads only, e.g. stamp PNGs). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Bytes of a readStoredFile result, whichever form the main process sent. */
export function storedResultBytes(result: {
  data?: Uint8Array;
  dataBase64?: string;
}): Uint8Array<ArrayBuffer> | null {
  if (result.data instanceof Uint8Array) return result.data as Uint8Array<ArrayBuffer>;
  if (result.data && typeof result.data === "object") {
    // Structured clone across realms can yield a Uint8Array from another realm.
    return new Uint8Array(result.data as ArrayLike<number>);
  }
  if (typeof result.dataBase64 === "string") return base64ToBytes(result.dataBase64);
  return null;
}

/**
 * Ask the user to confirm. Desktop: native dialog with the Submittal Go icon.
 * Browser / older preload: window.confirm.
 */
export async function confirmDialog(opts: {
  title?: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}): Promise<boolean> {
  const desktop = getDesktopApi();
  if (desktop?.confirm) {
    try {
      const res = await desktop.confirm(opts);
      return Boolean(res.ok && res.confirmed);
    } catch {
      // fall back below
    }
  }
  return window.confirm(opts.detail ? `${opts.message}\n\n${opts.detail}` : opts.message);
}
