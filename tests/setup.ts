import "fake-indexeddb/auto";
import { File as NodeFile, Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, vi } from "vitest";

// Enable React act() environment for hook tests under Vitest/jsdom.
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * jsdom's File/Blob do not survive structuredClone (IndexedDB), which turns
 * them into empty {}. Prefer Node's implementations so File bytes round-trip.
 * Note: structuredClone(File) → Blob (name may be lost); callers that need
 * the filename should keep it in metadata (as companyDocuments already does).
 */
globalThis.Blob = NodeBlob as typeof globalThis.Blob;
globalThis.File = NodeFile as typeof globalThis.File;

/** Minimal BroadcastChannel — Node/jsdom natives are unreliable across peers here. */
class MockBroadcastChannel {
  static channels = new Map<string, Set<MockBroadcastChannel>>();
  name: string;
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(name: string) {
    this.name = name;
    const set = MockBroadcastChannel.channels.get(name) ?? new Set();
    set.add(this);
    MockBroadcastChannel.channels.set(name, set);
  }

  postMessage(data: unknown) {
    const peers = MockBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer === this) continue;
      peer.onmessage?.({ data } as MessageEvent);
    }
  }

  close() {
    MockBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

// Always override — Node 22 ships BroadcastChannel but it is not suitable here.
// @ts-expect-error test polyfill
globalThis.BroadcastChannel = MockBroadcastChannel;

const KNOWN_DBS = [
  "submittal-maker",
  "submittal-company-docs",
  "submittal-image-assets",
];

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    const done = () => resolve();
    req.onsuccess = done;
    req.onerror = done;
    req.onblocked = done;
    // fake-indexeddb can hang if a connection never closes — cap wait.
    setTimeout(done, 200);
  });
}

async function clearKnownIndexedDatabases() {
  await Promise.all(KNOWN_DBS.map(deleteDb));
}

beforeEach(async () => {
  MockBroadcastChannel.channels.clear();
  localStorage.clear();
  sessionStorage.clear();

  const { resetFileStoreForTests } = await import("@/app/lib/fileStore");
  const { resetCompanyDocumentsForTests } = await import(
    "@/app/lib/companyDocuments"
  );
  const { resetImageAssetsForTests } = await import("@/app/lib/imageAssets");
  // Drop cached handles BEFORE delete so connections are not held open.
  resetFileStoreForTests();
  resetCompanyDocumentsForTests();
  resetImageAssetsForTests();
  await clearKnownIndexedDatabases();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // Re-assert File/Blob/BroadcastChannel after unstubAllGlobals.
  globalThis.Blob = NodeBlob as typeof globalThis.Blob;
  globalThis.File = NodeFile as typeof globalThis.File;
  // @ts-expect-error test polyfill
  globalThis.BroadcastChannel = MockBroadcastChannel;
});
