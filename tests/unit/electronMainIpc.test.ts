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
    dialog: {},
    shell: {},
    nativeImage: {},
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
    const got = (await read({}, { id: "a1" })) as { ok: boolean; dataBase64: string; name: string };
    expect(got.ok).toBe(true);
    expect(Buffer.from(got.dataBase64, "base64").toString()).toBe("pdf");
    expect(got.name).toBe("a.pdf");
    expect(await read({}, { id: "missing" })).toEqual({ ok: false, missing: true });
    expect(await handlers.get("desktop:listStoredFileIds")!({})).toEqual({ ok: true, ids: ["a1"] });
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
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalled());
    expect(fs.existsSync(path.join(dir, "stored-files", "big.bin"))).toBe(true);

    // Second before-quit (from app.quit) proceeds without blocking.
    const preventAgain = vi.fn();
    appEvents.get("before-quit")!({ preventDefault: preventAgain });
    expect(preventAgain).not.toHaveBeenCalled();
  });
});
