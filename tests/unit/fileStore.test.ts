import { describe, expect, it, vi } from "vitest";
import {
  deleteFile,
  deleteFileKeys,
  getFile,
  getFileRetry,
  listFileKeys,
  putFile,
} from "@/app/lib/fileStore";
import { makePdfFile } from "../helpers/pdfFixtures";

describe("fileStore", () => {
  it("puts and gets a file by id", async () => {
    const file = await makePdfFile(1, "stored.pdf");
    await putFile("att-1", file);
    const loaded = await getFile("att-1");
    expect(loaded).not.toBeNull();
    // structuredClone(File) → Blob in Node; bytes and MIME are preserved.
    expect(loaded!.size).toBe(file.size);
    expect(loaded!.type).toBe("application/pdf");
    const header = new Uint8Array(await loaded!.arrayBuffer()).slice(0, 4);
    expect(String.fromCharCode(...header)).toBe("%PDF");
  });

  it("returns null for missing keys", async () => {
    expect(await getFile("nope")).toBeNull();
  });

  it("deletes a single file", async () => {
    await putFile("x", await makePdfFile(1));
    await deleteFile("x");
    expect(await getFile("x")).toBeNull();
  });

  it("lists string keys and bulk-deletes", async () => {
    await putFile("a", await makePdfFile(1));
    await putFile("b", await makePdfFile(1));
    await putFile("c", await makePdfFile(1));
    const keys = await listFileKeys();
    expect(keys.sort()).toEqual(["a", "b", "c"]);

    await deleteFileKeys(["a", "c"]);
    expect((await listFileKeys()).sort()).toEqual(["b"]);
  });

  it("no-ops deleteFileKeys with an empty list", async () => {
    await putFile("keep", await makePdfFile(1));
    await deleteFileKeys([]);
    expect(await getFile("keep")).not.toBeNull();
  });

  it("getFileRetry returns the file once available", async () => {
    const file = await makePdfFile(1, "late.pdf");
    const promise = getFileRetry("late", 5, 5);
    await new Promise((r) => setTimeout(r, 8));
    await putFile("late", file);
    const loaded = await promise;
    expect(loaded?.size).toBe(file.size);
    expect(loaded?.type).toBe("application/pdf");
  });

  it("getFileRetry returns null after exhausting attempts", async () => {
    const spy = vi.spyOn(window, "setTimeout");
    expect(await getFileRetry("never", 3, 1)).toBeNull();
    expect(spy).toHaveBeenCalled();
  });
});
