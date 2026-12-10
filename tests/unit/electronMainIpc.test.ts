import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const mainPath = path.resolve(__dirname, "../../electron/main.cjs");
const storagePath = path.resolve(__dirname, "../../electron/storage.cjs");

type Handler = (event: unknown, payload?: unknown) => unknown;

/** Load electron/main.cjs against a stubbed `electron` module. */
function loadMain(userData: string) {
  const handlers = new Map<string, Handler>();
  const listeners = new Map<string, Handler>();
  const appEvents = new Map<string, (...args: unknown[]) => void>();
  const app = {
    isPackaged: false,
    getPath: vi.fn(() => userData),
    setName: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    on: vi.fn((name: string, fn: (...args: unknown[]) => void) => appEvents.set(name, fn)),
    whenReady: vi.fn(() => new Promise(() => undefined)),
    quit: vi.fn(),
    dock: undefined,
  };
  const electronStub = {
    app,
    BrowserWindow: { fromWebContents: vi.fn(), getAllWindows: vi.fn(() => []) },
    ipcMain: {
      handle: (name: string, fn: Handler) => handlers.set(name, fn),
      on: (name: string, fn: Handler) => listeners.set(name, fn),
    },
    dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
    shell: {},
    nativeImage: { createFromPath: vi.fn((p: string) => ({ isEmpty: () => false, path: p })) },
    utilityProcess: {},
    session: { defaultSession: { flushStorageData: vi.fn(async () => undefined) } },
  };

  const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (
    request: unknown,
    ...rest: unknown[]
  ) {
    if (request === "electron") return electronStub;
    return originalLoad.call(this, request, ...rest);
  };
  try {
    delete require.cache[mainPath];
    delete require.cache[storagePath];
    require(mainPath);
  } finally {
    (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad;
  }
  return { handlers, listeners, appEvents, app, electronStub };
}

describe("electron/main.cjs IPC wiring", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-main-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips stored files and reports missing files", async () => {
    const { handlers } = loadMain(dir);
    const write = handlers.get("desktop:writeStoredFile")!;
    const read = handlers.get("desktop:readStoredFile")!;
    expect(
      await write({}, { id: "a1", dataBase64: Buffer.from("pdf").toString("base64"), name: "a.pdf" }),
    ).toEqual({ ok: true });
    const got = (await read({}, { id: "a1" })) as { ok: boolean; data: Uint8Array; name: string };
    expect(got.ok).toBe(true);
    expect(got.data).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(got.data).toString()).toBe("pdf");
    expect(got.name).toBe("a.pdf");
    expect(await read({}, { id: "missing" })).toEqual({ ok: false, missing: true });
    expect(await handlers.get("desktop:listStoredFileIds")!({})).toEqual({ ok: true, ids: ["a1"] });

    // Raw binary writes (no base64) and metadata-only listing by prefix.
    expect(
      await write({}, { id: "cd.doc1", data: new Uint8Array([1, 2, 3]), name: "Doc.pdf", record: { label: "Doc" } }),
    ).toEqual({ ok: true });
    expect(await handlers.get("desktop:listStoredFiles")!({}, { prefix: "cd" })).toEqual({
      ok: true,
      files: [{ id: "cd.doc1", name: "Doc.pdf", type: "application/pdf", record: { label: "Doc" }, size: 3 }],
    });
  });

  it("serves a synchronous state snapshot and persists state writes", async () => {
    const { handlers, listeners } = loadMain(dir);
    expect(await handlers.get("desktop:stateSet")!({}, { key: "k", value: "v" })).toEqual({ ok: true });
    const event: { returnValue?: unknown } = {};
    listeners.get("desktop:stateSnapshotSync")!(event);
    expect(event.returnValue).toEqual({ ok: true, state: { k: "v" } });

    // A new main process (app restart) sees the same state.
    const restarted = loadMain(dir);
    const event2: { returnValue?: unknown } = {};
    restarted.listeners.get("desktop:stateSnapshotSync")!(event2);
    expect(event2.returnValue).toEqual({ ok: true, state: { k: "v" } });
  });

  it("holds quit until queued writes are flushed", async () => {
    const { handlers, appEvents, app } = loadMain(dir);
    void handlers.get("desktop:writeStoredFile")!(
      {},
      { id: "big", dataBase64: Buffer.alloc(1_000_000, 1).toString("base64") },
    );
    const preventDefault = vi.fn();
    appEvents.get("before-quit")!({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    // Windows CI: Defender scans the new file and a locked rename is retried for
    // up to ~2s, so allow well past the default 1s (the app itself caps at 15s).
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalled(), { timeout: 20_000, interval: 50 });
    expect(fs.existsSync(path.join(dir, "stored-files", "big.bin"))).toBe(true);

    // Second before-quit (from app.quit) proceeds without blocking.
    const preventAgain = vi.fn();
    appEvents.get("before-quit")!({ preventDefault: preventAgain });
    expect(preventAgain).not.toHaveBeenCalled();
  });

  it("shows a native confirm dialog with the Submittal Go icon", async () => {
    const { handlers, electronStub } = loadMain(dir);
    const confirm = handlers.get("desktop:confirm")!;
    const sender = {};
    expect(
      await confirm({ sender }, { message: "Start a new submittal?", confirmLabel: "Start new" }),
    ).toEqual({ ok: true, confirmed: true });
    const options = (electronStub.dialog.showMessageBox as ReturnType<typeof vi.fn>).mock.calls[0]!.at(-1) as {
      icon: { path: string };
      buttons: string[];
      cancelId: number;
    };
    expect(options.icon.path).toMatch(/electron[\\/]assets[\\/]icon\.png$/);
    expect(options.buttons).toEqual(["Cancel", "Start new"]);
    expect(options.cancelId).toBe(0);

    (electronStub.dialog.showMessageBox as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ response: 0 });
    expect(await confirm({ sender }, { message: "x" })).toEqual({ ok: true, confirmed: false });
  });

  it("logs GPU process crashes to userData/logs/crash.log", () => {
    const { appEvents } = loadMain(dir);
    appEvents.get("child-process-gone")!({}, { type: "GPU", reason: "crashed", exitCode: -1 });
    const log = fs.readFileSync(path.join(dir, "logs", "crash.log"), "utf8");
    expect(log).toContain("child-process-gone");
    expect(log).toContain('"type":"GPU"');
  });
});
