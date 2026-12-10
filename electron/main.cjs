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
  session,
} = require("electron");
const path = require("path");
const fs = require("fs/promises");
const fsSync = require("fs");
const http = require("http");
const net = require("net");
const { pathToFileURL } = require("url");
const { createStorage } = require("./storage.cjs");

const isDev = !app.isPackaged && process.env.SUBMITTAL_DESKTOP_PROD !== "1";
const DEV_URL = process.env.SUBMITTAL_DESKTOP_URL || "http://localhost:3010";

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Electron.UtilityProcess | null} */
let nextServerProcess = null;
/** @type {string | null} */
let productionUrl = null;
/** @type {ReturnType<typeof createStorage> | null} */
let storage = null;

function getStorage() {
  if (!storage) {
    storage = createStorage(app.getPath("userData"));
    storage.loadStateSync();
  }
  return storage;
}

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

/** Append one line to userData/logs/crash.log (best effort). */
function logCrash(kind, details) {
  const line = `${new Date().toISOString()} ${kind} ${JSON.stringify(details ?? {})}\n`;
  console.error(`[crash] ${line.trim()}`);
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fsSync.mkdirSync(dir, { recursive: true });
    fsSync.appendFileSync(path.join(dir, "crash.log"), line);
  } catch {
    // ignore
  }
}

/** Reloads after renderer crashes, capped so a crash loop cannot spin forever. */
const recentRendererReloads = [];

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

  // If the page's process dies (out of memory, GPU driver fault, …) reload it.
  // All app data is on disk, so the user lands back where they were.
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    logCrash("render-process-gone", details);
    if (!details || details.reason === "clean-exit") return;
    const now = Date.now();
    while (recentRendererReloads.length && now - recentRendererReloads[0] > 60_000) {
      recentRendererReloads.shift();
    }
    if (recentRendererReloads.length >= 3) return;
    recentRendererReloads.push(now);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
  });

  void mainWindow.loadURL(loadUrl);
}

// Show as "Submittal Go" in the menu bar while unpackaged.
app.setName("Submittal Go");

// One instance only: a second copy would start its own server on another port and
// write the same userData files concurrently. Focus the existing window instead.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  applyDockIcon();
  // Load durable state before any renderer asks for it.
  getStorage();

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

/** Set once pending disk writes have been flushed and quitting may proceed. */
let storageFlushedForQuit = false;

app.on("before-quit", (event) => {
  if (storageFlushedForQuit || !storage) {
    stopProductionServer();
    return;
  }
  // Hold the quit until every queued write (PDFs, stamps, state) is on disk.
  event.preventDefault();
  void (async () => {
    try {
      await session.defaultSession.flushStorageData();
    } catch {
      // ignore
    }
    try {
      await Promise.race([
        storage.drain(),
        new Promise((resolve) => setTimeout(resolve, 15000)),
      ]);
    } catch (err) {
      console.error("[storage] drain before quit failed", err);
    }
    storageFlushedForQuit = true;
    stopProductionServer();
    app.quit();
  })();
});

// GPU / utility process crashes (the window flickers when the GPU process restarts).
app.on("child-process-gone", (_event, details) => {
  logCrash("child-process-gone", details);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** User data folder for local PDF scratch. */
ipcMain.handle("desktop:getUserDataPath", () => app.getPath("userData"));

/** Persistent PDF/blob store under userData (see electron/storage.cjs). */
function errorMessage(err, fallback) {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Raw bytes from IPC (Uint8Array/ArrayBuffer — no base64), or legacy base64. */
function payloadBytes(data, dataBase64) {
  if (data instanceof Uint8Array) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (typeof dataBase64 === "string") return Buffer.from(dataBase64, "base64");
  return null;
}

ipcMain.handle("desktop:writeStoredFile", async (_event, payload) => {
  const { id, data, dataBase64, name, type, record } = payload ?? {};
  if (typeof id !== "string" || !id) {
    return { ok: false, message: "Missing file id." };
  }
  const bytes = payloadBytes(data, dataBase64);
  if (!bytes) {
    return { ok: false, message: "Missing file data." };
  }
  try {
    await getStorage().writeStoredFile({
      id,
      data: bytes,
      name,
      type,
      record,
    });
    return { ok: true };
  } catch (err) {
    console.error("[storage] write failed", id, err);
    return { ok: false, message: errorMessage(err, "Failed to write stored file.") };
  }
});

ipcMain.handle("desktop:readStoredFile", async (_event, payload) => {
  const { id } = payload ?? {};
  if (typeof id !== "string" || !id) {
    return { ok: false, message: "Missing file id." };
  }
  try {
    const result = await getStorage().readStoredFile(id);
    if (!result.ok) {
      if (!result.missing) console.error("[storage] read failed", id, result.message);
      return result;
    }
    // Raw bytes: Electron IPC structured-clones them (no base64 inflation/encoding).
    return {
      ok: true,
      data: new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength),
      name: result.name,
      type: result.type,
      record: result.record,
    };
  } catch (err) {
    console.error("[storage] read failed", id, err);
    return { ok: false, message: errorMessage(err, "Failed to read stored file.") };
  }
});

ipcMain.handle("desktop:deleteStoredFile", async (_event, payload) => {
  const { id } = payload ?? {};
  if (typeof id !== "string" || !id) {
    return { ok: false, message: "Missing file id." };
  }
  try {
    await getStorage().deleteStoredFile(id);
    return { ok: true };
  } catch (err) {
    console.error("[storage] delete failed", id, err);
    return { ok: false, message: errorMessage(err, "Failed to delete stored file.") };
  }
});

ipcMain.handle("desktop:listStoredFiles", async (_event, payload) => {
  const { prefix } = payload ?? {};
  if (typeof prefix !== "string" || !prefix) {
    return { ok: false, files: [], message: "Missing prefix." };
  }
  try {
    return { ok: true, files: await getStorage().listStoredFileMeta(prefix) };
  } catch (err) {
    return { ok: false, files: [], message: errorMessage(err, "Failed to list stored files.") };
  }
});

/** When this app session started; startup cleanup never deletes newer files. */
const APP_STARTED_AT = Date.now();
let startupCleanupDone = false;

/**
 * Remove stored files nothing refers to. The renderer calls this after it has
 * migrated legacy browser-storage state, so references are complete.
 *   reason "startup": once per app session, only files older than app start.
 *   reason "new-submittal": also removes this session's unused stamp copies.
 */
ipcMain.handle("desktop:cleanupStoredFiles", async (_event, payload) => {
  const reason = payload && payload.reason === "new-submittal" ? "new-submittal" : "startup";
  if (reason === "startup" && startupCleanupDone) return { ok: true, deleted: [] };
  try {
    const deleted = await getStorage().cleanupOrphans({
      olderThanMs: APP_STARTED_AT,
      includeRecentOverlayImages: reason === "new-submittal",
    });
    if (reason === "startup") startupCleanupDone = true;
    if (deleted.length > 0) console.log(`[storage] removed ${deleted.length} unused file(s)`);
    return { ok: true, deleted };
  } catch (err) {
    console.error("[storage] cleanup failed", err);
    return { ok: false, deleted: [], message: errorMessage(err, "Cleanup failed.") };
  }
});

ipcMain.handle("desktop:listStoredFileIds", async () => {
  try {
    return { ok: true, ids: await getStorage().listStoredFileIds() };
  } catch (err) {
    return {
      ok: false,
      ids: [],
      message: errorMessage(err, "Failed to list stored files."),
    };
  }
});

/**
 * Small JSON app state (form, attachments list, overlay layer, …). The preload
 * loads a snapshot synchronously so pages can read state during first render,
 * independent of the page origin (localStorage is tied to the server port).
 */
ipcMain.on("desktop:stateSnapshotSync", (event) => {
  try {
    event.returnValue = { ok: true, state: getStorage().getStateSnapshot() };
  } catch (err) {
    event.returnValue = { ok: false, state: {}, message: errorMessage(err, "State unavailable.") };
  }
});

ipcMain.handle("desktop:stateSet", async (_event, payload) => {
  const { key, value } = payload ?? {};
  try {
    await getStorage().setState(key, value);
    return { ok: true };
  } catch (err) {
    console.error("[storage] state write failed", key, err);
    return { ok: false, message: errorMessage(err, "Failed to save state.") };
  }
});

ipcMain.handle("desktop:stateRemove", async (_event, payload) => {
  const { key } = payload ?? {};
  try {
    await getStorage().removeState(key);
    return { ok: true };
  } catch (err) {
    console.error("[storage] state remove failed", key, err);
    return { ok: false, message: errorMessage(err, "Failed to remove state.") };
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

/**
 * Native confirm dialog with the Submittal Go (SW) icon. `window.confirm` in
 * Electron shows Electron's own icon instead of the app's.
 */
ipcMain.handle("desktop:confirm", async (event, payload) => {
  const { title, message, detail, confirmLabel, cancelLabel } = payload ?? {};
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
  const icon = fsSync.existsSync(ICON_PNG) ? nativeImage.createFromPath(ICON_PNG) : undefined;
  const options = {
    type: "question",
    title: typeof title === "string" && title ? title : "Submittal Go",
    message: typeof message === "string" ? message : "",
    detail: typeof detail === "string" && detail ? detail : undefined,
    buttons: [
      typeof cancelLabel === "string" && cancelLabel ? cancelLabel : "Cancel",
      typeof confirmLabel === "string" && confirmLabel ? confirmLabel : "OK",
    ],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
    ...(icon && !icon.isEmpty() ? { icon } : {}),
  };
  const result = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return { ok: true, confirmed: result.response === 1 };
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
