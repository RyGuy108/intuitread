import { describe, expect, it } from "vitest";

import { withNew } from "./use-on-return";

describe("withNew", () => {
  it("adds what is new and leaves the rest as it is", () => {
    const mine = { id: "a", text: "being edited" };
    expect(withNew([mine], [{ id: "a", text: "saved" }, { id: "b", text: "Claude's" }])).toEqual([
      mine,
      { id: "b", text: "Claude's" },
    ]);
  });

  it("returns the same list when nothing is new, so that nothing is drawn again", () => {
    const now = [{ id: "a" }];
    expect(withNew(now, [{ id: "a" }])).toBe(now);
  });
});
