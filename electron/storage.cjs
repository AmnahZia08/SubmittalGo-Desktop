/**
 * Durable storage for the Electron main process.
 *
 * Two stores live under userData:
 *   - stored-files/<id>.bin + <id>.json  (PDFs, stamp PNGs, company docs)
 *   - state/<key>.json                   (small JSON app state: form, overlays, …)
 *
 * Every write is atomic (unique temp file → fsync → rename over the target, no
 * delete gap), serialized per id, and retried when Windows briefly locks a file
 * (Defender / Search indexer / backup tools return EPERM, EBUSY or EACCES).
 * Reads distinguish "missing" from "failed" so callers never mistake a transient
 * lock for an empty store.
 */
const path = require("path");
const fs = require("fs/promises");
const fsSync = require("fs");
const crypto = require("crypto");

const TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES", "EMFILE", "ENFILE", "EAGAIN"]);
const RETRY_DELAYS_MS = [20, 40, 80, 120, 200, 300, 400, 500, 600];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorCode(err) {
  return err && typeof err === "object" && "code" in err ? String(err.code) : "";
}

function isTransient(err) {
  return TRANSIENT_CODES.has(errorCode(err));
}

/** Run fn, retrying transient filesystem errors with backoff (~2.3s total). */
async function withRetry(fn) {
  let lastErr;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransient(err) || attempt === RETRY_DELAYS_MS.length) throw err;
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
  throw lastErr;
}

/**
 * Write `data` to `target` atomically: readers see either the old or the new
 * content, never a partial file and never a missing file.
 */
async function writeFileAtomic(target, data) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const handle = await fs.open(tmp, "w");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    // fs.rename replaces an existing target on macOS and Windows (MoveFileEx
    // REPLACE_EXISTING). Retry while another process holds the target open.
    await withRetry(() => fs.rename(tmp, target));
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

async function readFileWithRetry(file, encoding) {
  return withRetry(() => (encoding ? fs.readFile(file, encoding) : fs.readFile(file)));
}

/** Serializes async work per key so two writes to one id never interleave. */
class KeyedQueue {
  constructor() {
    /** @type {Map<string, Promise<unknown>>} */
    this.tails = new Map();
  }

  run(key, task) {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }

  /** Resolves once every queued task (including ones queued meanwhile) settled. */
  async drain() {
    while (this.tails.size > 0) {
      await Promise.all([...this.tails.values()]);
    }
  }
}

function safeId(id) {
  const safe = String(id || "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 180);
  if (!safe) throw new Error("Invalid id.");
  return safe;
}

function createStorage(userDataDir) {
  const filesDir = path.join(userDataDir, "stored-files");
  const stateDir = path.join(userDataDir, "state");
  const queue = new KeyedQueue();

  function filePaths(id) {
    const safe = safeId(id);
    return {
      bin: path.join(filesDir, `${safe}.bin`),
      meta: path.join(filesDir, `${safe}.json`),
    };
  }

  /* ---------------------------- stored files ---------------------------- */

  function writeStoredFile({ id, data, name, type, record }) {
    return queue.run(`file:${safeId(id)}`, async () => {
      const { bin, meta } = filePaths(id);
      const metaBody = {
        name: typeof name === "string" && name ? name : `${safeId(id)}.pdf`,
        type: typeof type === "string" && type ? type : "application/pdf",
      };
      if (record && typeof record === "object" && !Array.isArray(record)) {
        metaBody.record = record;
      }
      // Bytes first, then metadata: a crash in between leaves the new bytes with
      // the previous metadata (same id/kind), never metadata pointing at nothing.
      await writeFileAtomic(bin, data);
      await writeFileAtomic(meta, JSON.stringify(metaBody));
    });
  }

  /**
   * @returns {Promise<{ok: true, data: Buffer, name: string, type: string, record?: object}
   *   | {ok: false, missing: true} | {ok: false, message: string}>}
   */
  function readStoredFile(id) {
    // Queue behind pending writes to the same id so a read never sees stale bytes.
    return queue.run(`file:${safeId(id)}`, async () => {
      const { bin, meta } = filePaths(id);
      let data;
      try {
        data = await readFileWithRetry(bin);
      } catch (err) {
        if (errorCode(err) === "ENOENT") return { ok: false, missing: true };
        return {
          ok: false,
          message: `Could not read stored file (${errorCode(err) || "error"}).`,
        };
      }
      let name = `${safeId(id)}.pdf`;
      let type = "application/pdf";
      let record;
      try {
        const parsed = JSON.parse(await readFileWithRetry(meta, "utf8"));
        if (parsed && typeof parsed.name === "string" && parsed.name) name = parsed.name;
        if (parsed && typeof parsed.type === "string" && parsed.type) type = parsed.type;
        if (parsed && parsed.record && typeof parsed.record === "object" && !Array.isArray(parsed.record)) {
          record = parsed.record;
        }
      } catch (err) {
        // Missing metadata is tolerated (legacy files); a locked/corrupt one is not
        // silently ignored when the record carries required fields (stamps, docs).
        if (errorCode(err) !== "ENOENT" && !(err instanceof SyntaxError)) {
          return {
            ok: false,
            message: `Could not read stored file metadata (${errorCode(err) || "error"}).`,
          };
        }
      }
      return { ok: true, data, name, type, record };
    });
  }

  function deleteStoredFile(id) {
    return queue.run(`file:${safeId(id)}`, async () => {
      const { bin, meta } = filePaths(id);
      for (const file of [bin, meta]) {
        try {
          await withRetry(() => fs.unlink(file));
        } catch (err) {
          if (errorCode(err) !== "ENOENT") throw err;
        }
      }
    });
  }

  async function listStoredFileIds() {
    let entries = [];
    try {
      entries = await withRetry(() => fs.readdir(filesDir));
    } catch (err) {
      if (errorCode(err) === "ENOENT") return [];
      throw err;
    }
    return entries.filter((n) => n.endsWith(".bin")).map((n) => n.slice(0, -4));
  }

  /**
   * Metadata of every stored file whose id starts with `${prefix}.` — reads only
   * the small .json sidecars, never the file bytes (fast listing of company docs).
   */
  async function listStoredFileMeta(prefix) {
    const head = `${safeId(prefix)}.`;
    let entries = [];
    try {
      entries = await withRetry(() => fs.readdir(filesDir));
    } catch (err) {
      if (errorCode(err) === "ENOENT") return [];
      throw err;
    }
    const ids = entries
      .filter((n) => n.endsWith(".bin") && n.startsWith(head))
      .map((n) => n.slice(0, -4));
    const out = [];
    for (const id of ids) {
      const { bin, meta } = filePaths(id);
      let parsed = null;
      try {
        parsed = JSON.parse(await readFileWithRetry(meta, "utf8"));
      } catch (err) {
        if (errorCode(err) !== "ENOENT" && !(err instanceof SyntaxError)) throw err;
      }
      let size = 0;
      try {
        size = (await withRetry(() => fs.stat(bin))).size;
      } catch (err) {
        if (errorCode(err) === "ENOENT") continue; // deleted meanwhile
        throw err;
      }
      out.push({
        id,
        name: parsed && typeof parsed.name === "string" && parsed.name ? parsed.name : id,
        type: parsed && typeof parsed.type === "string" && parsed.type ? parsed.type : "application/octet-stream",
        record:
          parsed && parsed.record && typeof parsed.record === "object" && !Array.isArray(parsed.record)
            ? parsed.record
            : {},
        size,
      });
    }
    return out;
  }

  /**
   * Delete stored files nothing refers to (see electron/cleanup.cjs).
   * Files written after `olderThanMs` are kept — a file saved moments before its
   * reference lands in state must never be mistaken for an orphan — except
   * placed-stamp image copies when `includeRecentOverlayImages` is set.
   */
  async function cleanupOrphans({ olderThanMs, includeRecentOverlayImages = false }) {
    const { findOrphanedStoredFiles } = require("./cleanup.cjs");
    // Wait for queued writes so state and files on disk agree.
    await queue.drain();
    const ids = await listStoredFileIds();
    const candidates = findOrphanedStoredFiles(ids, Object.fromEntries(state));
    const deleted = [];
    for (const id of candidates) {
      const recentAllowed = includeRecentOverlayImages && id.startsWith("ovimg.");
      if (!recentAllowed) {
        try {
          const { bin } = filePaths(id);
          const { mtimeMs } = await withRetry(() => fs.stat(bin));
          if (mtimeMs >= olderThanMs) continue;
        } catch {
          continue;
        }
      }
      try {
        await deleteStoredFile(id);
        deleted.push(id);
      } catch {
        // Locked right now — try again next time.
      }
    }
    return deleted;
  }

  /* -------------------------------- state ------------------------------- */

  /** In-memory copy is authoritative; disk is written through in order. */
  /** @type {Map<string, string>} */
  const state = new Map();

  function statePaths(key) {
    const safe = safeId(key);
    return {
      file: path.join(stateDir, `${safe}.json`),
      bak: path.join(stateDir, `${safe}.json.bak`),
    };
  }

  function readStateFileSync(file) {
    const raw = fsSync.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.value !== "string") {
      throw new SyntaxError("Malformed state file.");
    }
    return parsed;
  }

  /** Load every state key from disk (sync — runs once before any window opens). */
  function loadStateSync() {
    state.clear();
    let names = [];
    try {
      names = fsSync.readdirSync(stateDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(stateDir, name);
      let parsed = null;
      try {
        parsed = readStateFileSync(file);
      } catch {
        // Corrupt or half-written primary → fall back to the last good copy.
        try {
          parsed = readStateFileSync(`${file}.bak`);
        } catch {
          parsed = null;
        }
      }
      if (parsed && typeof parsed.key === "string") {
        state.set(parsed.key, parsed.value);
      }
    }
  }

  function getStateSnapshot() {
    return Object.fromEntries(state);
  }

  function setState(key, value) {
    if (typeof key !== "string" || !key) throw new Error("Invalid state key.");
    if (typeof value !== "string") throw new Error("State values must be strings.");
    state.set(key, value);
    return queue.run(`state:${safeId(key)}`, async () => {
      // Write the latest value at execution time (coalesces rapid updates).
      if (!state.has(key)) return;
      const latest = state.get(key);
      const { file, bak } = statePaths(key);
      const body = JSON.stringify({ key, value: latest, savedAt: Date.now() });
      await writeFileAtomic(file, body);
      await writeFileAtomic(bak, body);
    });
  }

  function removeState(key) {
    if (typeof key !== "string" || !key) throw new Error("Invalid state key.");
    state.delete(key);
    return queue.run(`state:${safeId(key)}`, async () => {
      if (state.has(key)) return; // re-set while queued
      const { file, bak } = statePaths(key);
      for (const target of [file, bak]) {
        try {
          await withRetry(() => fs.unlink(target));
        } catch (err) {
          if (errorCode(err) !== "ENOENT") throw err;
        }
      }
    });
  }

  return {
    filesDir,
    stateDir,
    writeStoredFile,
    readStoredFile,
    deleteStoredFile,
    listStoredFileIds,
    listStoredFileMeta,
    cleanupOrphans,
    loadStateSync,
    getStateSnapshot,
    setState,
    removeState,
    drain: () => queue.drain(),
  };
}

module.exports = {
  createStorage,
  writeFileAtomic,
  withRetry,
  KeyedQueue,
  isTransient,
};
