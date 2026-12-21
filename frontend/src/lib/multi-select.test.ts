import { describe, expect, it } from "vitest";

import { combine, edgeScroll, rangeOf, rowsBetween } from "./multi-select";

const rows = ["a", "b", "c", "d"].map((id, index) => ({ id, top: index * 50, bottom: index * 50 + 50 }));

describe("rowsBetween", () => {
  it("takes every row the drag touches, in either direction", () => {
    expect(rowsBetween(rows, 60, 120)).toEqual(["b", "c"]);
    expect(rowsBetween(rows, 120, 60)).toEqual(["b", "c"]);
  });
  it("leaves out rows it only borders, and finds none in empty space", () => {
    expect(rowsBetween(rows, 50, 100)).toEqual(["b"]);
    expect(rowsBetween(rows, 260, 400)).toEqual([]);
  });
});

describe("combine", () => {
  const before = new Set(["a", "b"]);
  it("applies each mode without changing the earlier selection", () => {
    expect([...combine(before, ["c"], "replace")]).toEqual(["c"]);
    expect([...combine(before, ["b", "c"], "toggle")]).toEqual(["a", "c"]);
    expect([...combine(before, ["b", "c"], "add")]).toEqual(["a", "b", "c"]);
    expect([...combine(before, ["b", "c"], "remove")]).toEqual(["a"]);
    expect([...before]).toEqual(["a", "b"]);
  });
});

describe("rangeOf", () => {
  const order = ["a", "b", "c", "d"];
  it("includes both ends in list order", () => {
    expect(rangeOf(order, "d", "b")).toEqual(["b", "c", "d"]);
  });
  it("copes with a start that is no longer listed", () => {
    expect(rangeOf(order, null, "b")).toEqual(["b"]);
    expect(rangeOf(order, "gone", "b")).toEqual(["b"]);
    expect(rangeOf(order, "a", "gone")).toEqual([]);
  });
});

describe("edgeScroll", () => {
  it("scrolls only near an edge, and no faster than its limit outside the window", () => {
    expect(edgeScroll(400, 800)).toBe(0);
    expect(edgeScroll(10, 800)).toBeLessThan(0);
    expect(edgeScroll(790, 800)).toBeGreaterThan(0);
    expect(edgeScroll(-500, 800)).toBe(-18);
    expect(edgeScroll(5000, 800)).toBe(18);
  });
});
