/**
 * Electron main process.
 * Loads the Next.js Submittal Go UI and exposes native desktop APIs for PDF editing.
 *
 * Dev: loads http://localhost:3010 (Next `next dev`).
 * Packaged / production: runs Next standalone via utilityProcess (no extra Dock icon).
 */
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  nativeImage,
  utilityProcess,
} = require("electron");
const path = require("path");
const fs = require("fs/promises");
const fsSync = require("fs");
const http = require("http");
const net = require("net");
const { pathToFileURL } = require("url");

const isDev = !app.isPackaged && process.env.SUBMITTAL_DESKTOP_PROD !== "1";
const DEV_URL = process.env.SUBMITTAL_DESKTOP_URL || "http://localhost:3010";

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Electron.UtilityProcess | null} */
let nextServerProcess = null;
/** @type {string | null} */
let productionUrl = null;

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

function getStandaloneRoot() {
  if (app.isPackaged) {
    // See scripts/prepare-standalone.cjs — nested under electron-pack so node_modules survives.
    return path.join(process.resourcesPath, "standalone");
  }
  return path.join(__dirname, "..", ".next", "standalone");
}

/** Fixed port so IndexedDB/localStorage keep a stable origin across launches. */
const PROD_HOST = "127.0.0.1";
const PROD_PORT = 3010;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, PROD_HOST, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    server.on("error", reject);
  });
}

/** Prefer a stable port; fall back to an ephemeral one if it is busy. */
function resolveProductionPort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => {
      void getFreePort().then(resolve);
    });
    server.listen(PROD_PORT, PROD_HOST, () => {
      server.close((err) => {
        if (err) void getFreePort().then(resolve);
        else resolve(PROD_PORT);
      });
    });
  });
}

function waitForUrl(url, { timeoutMs = 60000, intervalMs = 250 } = {}) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve(undefined);
      });
      req.on("error", () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timed out waiting for Next server at ${url}`));
          return;
        }
        setTimeout(tryOnce, intervalMs);
      });
    };
    tryOnce();
  });
}

async function startProductionServer() {
  const standaloneRoot = getStandaloneRoot();
  const serverJs = path.join(standaloneRoot, "server.js");
  if (!fsSync.existsSync(serverJs)) {
    throw new Error(
      `Next standalone server not found at ${serverJs}.\n` +
        "Run `npm run build:next` before launching Electron in production mode."
    );
  }

  const port = await resolveProductionPort();
  const url = `http://${PROD_HOST}:${port}`;

  // utilityProcess keeps the Next server as a hidden helper.
  // Spawning Electron with ELECTRON_RUN_AS_NODE shows a second Dock tile ("EXEC")
  // on macOS; quitting that tile kills the server and blanks the window.
  nextServerProcess = utilityProcess.fork(serverJs, [], {
    cwd: standaloneRoot,
    serviceName: "Submittal Go server",
    stdio: "pipe",
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: PROD_HOST,
    },
  });

  nextServerProcess.stdout?.on("data", (chunk) => {
    const text = String(chunk).trim();
    if (text) console.log(`[next] ${text}`);
  });
  nextServerProcess.stderr?.on("data", (chunk) => {
    const text = String(chunk).trim();
    if (text) console.error(`[next] ${text}`);
  });
  nextServerProcess.on("exit", (code) => {
    console.log(`[next] server exited code=${code}`);
    nextServerProcess = null;
  });

  await waitForUrl(url);
  productionUrl = url;
  return url;
}

function stopProductionServer() {
  if (!nextServerProcess) return;
  try {
    nextServerProcess.kill();
  } catch {
    // ignore
  }
  nextServerProcess = null;
}

function createWindow(loadUrl) {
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

  void mainWindow.loadURL(loadUrl);
}

// Show as "Submittal Go" in the menu bar while unpackaged.
app.setName("Submittal Go");

app.whenReady().then(async () => {
  applyDockIcon();

  let loadUrl = DEV_URL;
  if (!isDev) {
    try {
      loadUrl = await startProductionServer();
    } catch (err) {
      console.error(err);
      dialog.showErrorBox(
        "Submittal Go failed to start",
        err instanceof Error ? err.message : String(err)
      );
      app.quit();
      return;
    }
  }

  createWindow(loadUrl);
  applyDockIcon();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(productionUrl || DEV_URL);
    }
  });
});

app.on("before-quit", () => {
  stopProductionServer();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** User data folder for local PDF scratch. */
ipcMain.handle("desktop:getUserDataPath", () => app.getPath("userData"));

/** Persistent PDF/blob store under userData — avoids flaky Chromium IndexedDB on Windows. */
function storedFilesDir() {
  return path.join(app.getPath("userData"), "stored-files");
}

function safeStoredFileId(id) {
  const safe = String(id || "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 180);
  if (!safe) throw new Error("Invalid file id.");
  return safe;
}

function storedFilePaths(id) {
  const safe = safeStoredFileId(id);
  const dir = storedFilesDir();
  return {
    dir,
    bin: path.join(dir, `${safe}.bin`),
    meta: path.join(dir, `${safe}.json`),
  };
}

ipcMain.handle("desktop:writeStoredFile", async (_event, payload) => {
  const { id, dataBase64, name, type, record } = payload ?? {};
  if (typeof id !== "string" || !id) {
    return { ok: false, message: "Missing file id." };
  }
  if (typeof dataBase64 !== "string") {
    return { ok: false, message: "Missing file data." };
  }
  try {
    const { dir, bin, meta } = storedFilePaths(id);
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${bin}.tmp`;
    const buf = Buffer.from(dataBase64, "base64");
    await fs.writeFile(tmp, buf);
    /** @type {Record<string, unknown>} */
    const metaBody = {
      name: typeof name === "string" && name ? name : `${safeStoredFileId(id)}.pdf`,
      type: typeof type === "string" && type ? type : "application/pdf",
    };
    if (record && typeof record === "object" && !Array.isArray(record)) {
      metaBody.record = record;
    }
    await fs.writeFile(meta, JSON.stringify(metaBody));
    try {
      await fs.unlink(bin);
    } catch {
      // first write
    }
    await fs.rename(tmp, bin);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to write stored file.",
    };
  }
});

ipcMain.handle("desktop:readStoredFile", async (_event, payload) => {
  const { id } = payload ?? {};
  if (typeof id !== "string" || !id) {
    return { ok: false, message: "Missing file id." };
  }
  try {
    const { bin, meta } = storedFilePaths(id);
    const buf = await fs.readFile(bin);
    let name = `${safeStoredFileId(id)}.pdf`;
    let type = "application/pdf";
    /** @type {Record<string, unknown> | undefined} */
    let record;
    try {
      const raw = await fs.readFile(meta, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.name === "string" && parsed.name) name = parsed.name;
      if (parsed && typeof parsed.type === "string" && parsed.type) type = parsed.type;
      if (parsed && parsed.record && typeof parsed.record === "object" && !Array.isArray(parsed.record)) {
        record = parsed.record;
      }
    } catch {
      // meta optional
    }
    return { ok: true, dataBase64: buf.toString("base64"), name, type, record };
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return { ok: false, missing: true };
    }
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to read stored file.",
    };
  }
});

ipcMain.handle("desktop:deleteStoredFile", async (_event, payload) => {
  const { id } = payload ?? {};
  if (typeof id !== "string" || !id) {
    return { ok: false, message: "Missing file id." };
  }
  try {
    const { bin, meta } = storedFilePaths(id);
    await Promise.allSettled([fs.unlink(bin), fs.unlink(meta)]);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Failed to delete stored file.",
    };
  }
});

ipcMain.handle("desktop:listStoredFileIds", async () => {
  try {
    const dir = storedFilesDir();
    let entries = [];
    try {
      entries = await fs.readdir(dir);
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        return { ok: true, ids: [] };
      }
      throw err;
    }
    const ids = entries
      .filter((name) => name.endsWith(".bin"))
      .map((name) => name.slice(0, -4));
    return { ok: true, ids };
  } catch (err) {
    return {
      ok: false,
      ids: [],
      message: err instanceof Error ? err.message : "Failed to list stored files.",
    };
  }
});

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
