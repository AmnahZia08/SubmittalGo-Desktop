/**
 * Preload bridge — safe APIs for the Next.js renderer.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("submittalDesktop", {
  isDesktop: true,
  getUserDataPath: () => ipcRenderer.invoke("desktop:getUserDataPath"),
  writeStoredFile: (payload) => ipcRenderer.invoke("desktop:writeStoredFile", payload),
  readStoredFile: (payload) => ipcRenderer.invoke("desktop:readStoredFile", payload),
  deleteStoredFile: (payload) => ipcRenderer.invoke("desktop:deleteStoredFile", payload),
  listStoredFileIds: () => ipcRenderer.invoke("desktop:listStoredFileIds"),
  openPdf: () => ipcRenderer.invoke("desktop:openPdf"),
  savePdf: (payload) => ipcRenderer.invoke("desktop:savePdf", payload),
  listSystemFonts: () => ipcRenderer.invoke("desktop:listSystemFonts"),
  readFontFile: (fontPath) => ipcRenderer.invoke("desktop:readFontFile", fontPath),
  openFont: () => ipcRenderer.invoke("desktop:openFont"),
  openExternal: (url) => ipcRenderer.invoke("desktop:openExternal", url),
  showItemInFolder: (filePath) =>
    ipcRenderer.invoke("desktop:showItemInFolder", filePath),
  closeWindow: () => ipcRenderer.invoke("desktop:closeWindow"),
});
