/**
 * Preload bridge — safe APIs for the Next.js renderer.
 */
const { contextBridge, ipcRenderer } = require("electron");

/**
 * Durable app state lives in the main process (userData/state). Load a snapshot
 * once per page load so reads are synchronous; writes update this cache at once
 * and are persisted by the main process in call order.
 */
/** @type {Record<string, string>} */
let stateCache = {};
try {
  const snapshot = ipcRenderer.sendSync("desktop:stateSnapshotSync");
  if (snapshot && snapshot.ok && snapshot.state && typeof snapshot.state === "object") {
    stateCache = { ...snapshot.state };
  }
} catch {
  stateCache = {};
}

contextBridge.exposeInMainWorld("submittalDesktop", {
  isDesktop: true,
  getState: (key) =>
    typeof key === "string" && Object.prototype.hasOwnProperty.call(stateCache, key)
      ? stateCache[key]
      : null,
  setState: (key, value) => {
    if (typeof key !== "string" || typeof value !== "string") {
      return Promise.resolve({ ok: false, message: "Invalid state write." });
    }
    stateCache[key] = value;
    return ipcRenderer.invoke("desktop:stateSet", { key, value });
  },
  removeState: (key) => {
    if (typeof key !== "string") {
      return Promise.resolve({ ok: false, message: "Invalid state key." });
    }
    delete stateCache[key];
    return ipcRenderer.invoke("desktop:stateRemove", { key });
  },
  getUserDataPath: () => ipcRenderer.invoke("desktop:getUserDataPath"),
  writeStoredFile: (payload) => ipcRenderer.invoke("desktop:writeStoredFile", payload),
  readStoredFile: (payload) => ipcRenderer.invoke("desktop:readStoredFile", payload),
  deleteStoredFile: (payload) => ipcRenderer.invoke("desktop:deleteStoredFile", payload),
  listStoredFileIds: () => ipcRenderer.invoke("desktop:listStoredFileIds"),
  listStoredFiles: (payload) => ipcRenderer.invoke("desktop:listStoredFiles", payload),
  cleanupStoredFiles: (payload) => ipcRenderer.invoke("desktop:cleanupStoredFiles", payload),
  openPdf: () => ipcRenderer.invoke("desktop:openPdf"),
  savePdf: (payload) => ipcRenderer.invoke("desktop:savePdf", payload),
  listSystemFonts: () => ipcRenderer.invoke("desktop:listSystemFonts"),
  readFontFile: (fontPath) => ipcRenderer.invoke("desktop:readFontFile", fontPath),
  openFont: () => ipcRenderer.invoke("desktop:openFont"),
  openExternal: (url) => ipcRenderer.invoke("desktop:openExternal", url),
  showItemInFolder: (filePath) =>
    ipcRenderer.invoke("desktop:showItemInFolder", filePath),
  closeWindow: () => ipcRenderer.invoke("desktop:closeWindow"),
  confirm: (payload) => ipcRenderer.invoke("desktop:confirm", payload),
});
