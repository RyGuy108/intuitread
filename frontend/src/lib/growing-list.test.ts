import { describe, expect, it } from "vitest";

import { FIRST_ROWS, keepSame, rowsToReach } from "./growing-list";

describe("keepSame", () => {
  const a = { id: "a", title: "A" };
  const b = { id: "b", title: "B" };

  it("gives back the same list when nothing changed", () => {
    const now = [a, b];
    expect(keepSame(now, [{ ...a }, { ...b }])).toBe(now);
  });

  it("replaces only what changed", () => {
    const next = keepSame([a, b], [{ ...a }, { id: "b", title: "New" }]);
    expect(next[0]).toBe(a);
    expect(next[1]).toEqual({ id: "b", title: "New" });
  });

  it("follows the new order, and what was added or taken away", () => {
    expect(keepSame([a, b], [{ ...b }, { ...a }])).toEqual([b, a]);
    expect(keepSame([a, b], [{ ...b }])).toEqual([b]);
    expect(keepSame([a], [{ ...a }, { ...b }])).toEqual([a, b]);
    expect(keepSame([a], [])).toEqual([]);
  });
});

describe("rowsToReach", () => {
  it("draws the usual first rows at the top, and enough for a page that was scrolled", () => {
    expect(rowsToReach(0, 900)).toBe(FIRST_ROWS);
    expect(rowsToReach(10_000, 900) * 50).toBeGreaterThanOrEqual(10_900);
  });
});
