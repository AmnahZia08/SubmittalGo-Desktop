import { describe, expect, it } from "vitest";
import { moveItem } from "@/app/lib/reorder";

describe("moveItem", () => {
  it("moves an item to sit immediately after the drop target", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 0)).toEqual(["a", "d", "b", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["a", "c", "b"]);
  });

  it("moves forward when dropping after a later index", () => {
    expect(moveItem([1, 2, 3, 4, 5], 1, 3)).toEqual([1, 3, 4, 2, 5]);
  });

  it("moves backward when dropping after an earlier index", () => {
    expect(moveItem([1, 2, 3, 4, 5], 4, 1)).toEqual([1, 2, 5, 3, 4]);
  });

  it("no-ops when fromIndex equals afterIndex", () => {
    const items = ["a", "b", "c"];
    const result = moveItem(items, 1, 1);
    expect(result).toEqual(items);
    expect(result).not.toBe(items);
  });

  it("no-ops when item is already immediately after the target", () => {
    expect(moveItem(["a", "b", "c"], 1, 0)).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });

  it("no-ops for out-of-range indices", () => {
    expect(moveItem(["a", "b"], -1, 0)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], 2, 0)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], 0, 2)).toEqual(["a", "b"]);
  });

  it("handles single-element and empty arrays", () => {
    expect(moveItem(["only"], 0, 0)).toEqual(["only"]);
    expect(moveItem([], 0, 0)).toEqual([]);
  });

  it("preserves object identity of moved elements", () => {
    const a = { id: "a" };
    const b = { id: "b" };
    const c = { id: "c" };
    const result = moveItem([a, b, c], 0, 2);
    expect(result[2]).toBe(a);
    expect(result[0]).toBe(b);
    expect(result[1]).toBe(c);
  });
});
