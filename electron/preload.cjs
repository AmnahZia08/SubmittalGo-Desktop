/**
 * Preload bridge — safe APIs for the Next.js renderer.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("submittalDesktop", {
  isDesktop: true,
  getUserDataPath: () => ipcRenderer.invoke("desktop:getUserDataPath"),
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
