/**
 * Electron main process.
 * Loads the Next.js Submittal Go UI and exposes native desktop APIs for PDF editing.
 */
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const fsSync = require("fs");
const { pathToFileURL } = require("url");

const isDev = !app.isPackaged;
const DEV_URL = process.env.SUBMITTAL_DESKTOP_URL || "http://localhost:3010";

/** @type {BrowserWindow | null} */
let mainWindow = null;

const ICON_PNG = path.join(__dirname, "assets", "icon.png");
const ICON_ICNS = path.join(__dirname, "assets", "icon.icns");

function resolveWindowIconPath() {
  // BrowserWindow.icon is mainly used on Windows/Linux; keep a path anyway.
  if (fsSync.existsSync(ICON_ICNS)) return ICON_ICNS;
  if (fsSync.existsSync(ICON_PNG)) return ICON_PNG;
  return undefined;
}

/** macOS dock needs a NativeImage (PNG is more reliable than ICNS here). */
function applyDockIcon() {
  if (process.platform !== "darwin" || !app.dock) return;
  if (!fsSync.existsSync(ICON_PNG)) return;
  const image = nativeImage.createFromPath(ICON_PNG);
  if (image.isEmpty()) return;
  app.dock.setIcon(image);
}

function createWindow() {
  const icon = resolveWindowIconPath();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 700,
    title: "Submittal Go",
    ...(icon ? { icon } : {}),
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

// Show as "Submittal Go" in the menu bar while unpackaged.
app.setName("Submittal Go");

app.whenReady().then(() => {
  applyDockIcon();
  createWindow();
  // Re-apply after the window exists — macOS sometimes resets to Electron.app's icon.
  applyDockIcon();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** User data folder for local PDF scratch. */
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

/** Close the sender window when it is a child edit window (not the main app). */
ipcMain.handle("desktop:closeWindow", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win === mainWindow) return { ok: false };
  win.close();
  return { ok: true };
});

// Silence unused import in some Electron versions
void pathToFileURL;
