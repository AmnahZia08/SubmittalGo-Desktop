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
  /** Disk-backed blob store under userData (reliable on Windows vs IndexedDB). */
  writeStoredFile: (payload: {
    id: string;
    dataBase64: string;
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
