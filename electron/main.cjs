/**
 * Electron main process.
 * Loads the Next.js Submittal Go UI and exposes native desktop APIs for PDF editing.
 */
const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const { pathToFileURL } = require("url");

const isDev = !app.isPackaged;
const DEV_URL = process.env.SUBMITTAL_DESKTOP_URL || "http://localhost:3010";

/** @type {BrowserWindow | null} */
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 700,
    title: "Submittal Go Desktop",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  if (isDev) {
    void mainWindow.loadURL(DEV_URL);
    // mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    // Production: Next standalone server should already be running, or load exported URL.
    void mainWindow.loadURL(DEV_URL);
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** User data folder for local PDF scratch / auth DB mirrors. */
ipcMain.handle("desktop:getUserDataPath", () => app.getPath("userData"));

ipcMain.handle("desktop:openPdf", async () => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
    title: "Open PDF",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: false, files: [] };
  }
  const files = [];
  for (const filePath of result.filePaths) {
    const buf = await fs.readFile(filePath);
    files.push({
      path: filePath,
      name: path.basename(filePath),
      dataBase64: buf.toString("base64"),
    });
  }
  return { ok: true, files };
});

ipcMain.handle("desktop:savePdf", async (_event, payload) => {
  const { dataBase64, defaultName } = payload ?? {};
  if (typeof dataBase64 !== "string") {
    return { ok: false, message: "Missing PDF data." };
  }
  const result = await dialog.showSaveDialog(mainWindow ?? undefined, {
    title: "Save PDF",
    defaultPath: defaultName || "document.pdf",
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  const buf = Buffer.from(dataBase64, "base64");
  await fs.writeFile(result.filePath, buf);
  return { ok: true, path: result.filePath };
});

ipcMain.handle("desktop:listSystemFonts", async () => {
  try {
    // Optional dependency — installed with the desktop app.
    const fontList = require("font-list");
    const fonts = await fontList.getFonts({ disableQuoting: true });
    return { ok: true, fonts: Array.isArray(fonts) ? fonts : [] };
  } catch (err) {
    return {
      ok: false,
      fonts: [],
      message: err instanceof Error ? err.message : "font-list unavailable",
    };
  }
});

ipcMain.handle("desktop:readFontFile", async (_event, fontPath) => {
  if (typeof fontPath !== "string" || !fontPath) {
    return { ok: false, message: "Invalid font path." };
  }
  try {
    const buf = await fs.readFile(fontPath);
    return { ok: true, dataBase64: buf.toString("base64"), name: path.basename(fontPath) };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to read font.",
    };
  }
});

ipcMain.handle("desktop:listCompanyDocuments", async () => {
  const dir = path.join(app.getAppPath(), "public", "company-documents");
  try {
    const entries = await fs.readdir(dir);
    const docs = entries
      .filter((name) => name.toLowerCase().endsWith(".pdf"))
      .sort((a, b) => a.localeCompare(b))
      .map((fileName) => ({
        fileName,
        label: fileName
          .replace(/\.pdf$/i, "")
          .replace(/[-_]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
        path: path.join(dir, fileName),
      }));
    return { ok: true, docs };
  } catch {
    return { ok: true, docs: [] };
  }
});

ipcMain.handle("desktop:readCompanyDocument", async (_event, fileName) => {
  if (typeof fileName !== "string" || fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) {
    return { ok: false, message: "Invalid document name." };
  }
  const filePath = path.join(app.getAppPath(), "public", "company-documents", fileName);
  try {
    const buf = await fs.readFile(filePath);
    return {
      ok: true,
      name: fileName,
      dataBase64: buf.toString("base64"),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to read document.",
    };
  }
});

ipcMain.handle("desktop:openFont", async () => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
    title: "Choose a font file to embed",
    properties: ["openFile"],
    filters: [{ name: "Fonts", extensions: ["ttf", "otf"] }],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: false };
  }
  const filePath = result.filePaths[0];
  try {
    const buf = await fs.readFile(filePath);
    return {
      ok: true,
      path: filePath,
      name: path.basename(filePath),
      dataBase64: buf.toString("base64"),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to read font.",
    };
  }
});

ipcMain.handle("desktop:openExternal", async (_event, url) => {
  if (typeof url === "string" && /^https?:/i.test(url)) {
    await shell.openExternal(url);
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle("desktop:showItemInFolder", async (_event, filePath) => {
  if (typeof filePath === "string" && filePath) {
    shell.showItemInFolder(filePath);
    return { ok: true };
  }
  return { ok: false };
});

// Silence unused import in some Electron versions
void pathToFileURL;
