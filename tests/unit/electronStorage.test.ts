import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const storageModulePath = path.resolve(__dirname, "../../electron/storage.cjs");

type Storage = {
  writeStoredFile: (opts: {
    id: string;
    data: Buffer;
    name?: string;
    type?: string;
    record?: Record<string, unknown>;
  }) => Promise<void>;
  readStoredFile: (id: string) => Promise<
    | { ok: true; data: Buffer; name: string; type: string; record?: Record<string, unknown> }
    | { ok: false; missing?: boolean; message?: string }
  >;
  deleteStoredFile: (id: string) => Promise<void>;
  listStoredFileIds: () => Promise<string[]>;
  loadStateSync: () => void;
  getStateSnapshot: () => Record<string, string>;
  setState: (key: string, value: string) => Promise<void>;
  removeState: (key: string) => Promise<void>;
  drain: () => Promise<void>;
  stateDir: string;
  filesDir: string;
};

function loadModule() {
  delete require.cache[storageModulePath];
  return require(storageModulePath) as {
    createStorage: (dir: string) => Storage;
    withRetry: <T>(fn: () => Promise<T>) => Promise<T>;
  };
}

describe("electron/storage.cjs", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sg-storage-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it("writes and reads a stored file with metadata", async () => {
    const storage = loadModule().createStorage(dir);
    await storage.writeStoredFile({
      id: "ia.abc",
      data: Buffer.from("png-bytes"),
      name: "Stamp",
      type: "image/png",
      record: { kind: "stamp", addedAt: 1 },
    });
    const read = await storage.readStoredFile("ia.abc");
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.data.toString()).toBe("png-bytes");
    expect(read.name).toBe("Stamp");
    expect(read.record).toEqual({ kind: "stamp", addedAt: 1 });
    expect(await storage.listStoredFileIds()).toEqual(["ia.abc"]);
  });

  it("reports missing separately from read errors", async () => {
    const storage = loadModule().createStorage(dir);
    expect(await storage.readStoredFile("nope")).toEqual({ ok: false, missing: true });
  });

  it("serializes concurrent writes to one id: last write wins, never torn or missing", async () => {
    const storage = loadModule().createStorage(dir);
    const writes = Array.from({ length: 25 }, (_, i) =>
      storage.writeStoredFile({ id: "same", data: Buffer.alloc(50_000, i) }),
    );
    // Interleave reads with the writes: each must see a complete file.
    const reads = Array.from({ length: 25 }, () => storage.readStoredFile("same"));
    await Promise.all(writes);
    for (const read of await Promise.all(reads)) {
      if (!read.ok) {
        // Only acceptable before the first write landed.
        expect(read).toEqual({ ok: false, missing: true });
        continue;
      }
      expect(read.data.length).toBe(50_000);
      expect(new Set(read.data).size).toBe(1);
    }
    const final = await storage.readStoredFile("same");
    expect(final.ok && final.data[0]).toBe(24);
    const leftovers = fs.readdirSync(storage.filesDir).filter((n) => n.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("retries Windows-style EPERM/EBUSY locks on rename", async () => {
    const mod = loadModule();
    const realRename = fsp.rename;
    let failures = 3;
    vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      if (failures > 0) {
        failures -= 1;
        const err = new Error("locked") as NodeJS.ErrnoException;
        err.code = failures % 2 === 0 ? "EPERM" : "EBUSY";
        throw err;
      }
      return realRename(from, to);
    });
    const storage = mod.createStorage(dir);
    await storage.writeStoredFile({ id: "locked", data: Buffer.from("ok") });
    const read = await storage.readStoredFile("locked");
    expect(read.ok && read.data.toString()).toBe("ok");
    expect(failures).toBe(0);
  });

  it("does not retry real errors", async () => {
    const mod = loadModule();
    let calls = 0;
    await expect(
      mod.withRetry(async () => {
        calls += 1;
        const err = new Error("nope") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }),
    ).rejects.toThrow("nope");
    expect(calls).toBe(1);
  });

  it("persists state across restarts and coalesces rapid writes", async () => {
    const storage = loadModule().createStorage(dir);
    storage.loadStateSync();
    const pending = [];
    for (let i = 0; i < 20; i++) pending.push(storage.setState("sm_attachments_v1", `[${i}]`));
    // Memory is updated synchronously.
    expect(storage.getStateSnapshot()).toEqual({ sm_attachments_v1: "[19]" });
    await Promise.all(pending);
    await storage.setState("other", "x");
    await storage.removeState("other");
    await storage.drain();

    const restarted = loadModule().createStorage(dir);
    restarted.loadStateSync();
    expect(restarted.getStateSnapshot()).toEqual({ sm_attachments_v1: "[19]" });
  });

  it("falls back to the backup copy when a state file is corrupt", async () => {
    const storage = loadModule().createStorage(dir);
    storage.loadStateSync();
    await storage.setState("layer", '{"version":1,"items":[]}');
    await storage.drain();
    fs.writeFileSync(path.join(storage.stateDir, "layer.json"), "{truncated");

    const restarted = loadModule().createStorage(dir);
    restarted.loadStateSync();
    expect(restarted.getStateSnapshot().layer).toBe('{"version":1,"items":[]}');
  });

  it("drain waits for queued writes", async () => {
    const storage = loadModule().createStorage(dir);
    void storage.writeStoredFile({ id: "big", data: Buffer.alloc(2_000_000, 7) });
    void storage.setState("k", "v");
    await storage.drain();
    expect(fs.existsSync(path.join(storage.filesDir, "big.bin"))).toBe(true);
    expect(fs.existsSync(path.join(storage.stateDir, "k.json"))).toBe(true);
  });
});
