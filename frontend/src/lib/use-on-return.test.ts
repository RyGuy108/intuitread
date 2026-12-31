import { describe, expect, it } from "vitest";

import { withNew, withSaved } from "./use-on-return";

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

describe("withSaved", () => {
  const a = { id: "a", text: "one" };
  const b = { id: "b", text: "two" };
  const idle = () => false;

  it("takes over what another window added, changed and deleted", () => {
    const now = [a, b];
    const c = { id: "c", text: "new" };
    expect(withSaved(now, now, [{ id: "a", text: "changed" }, c], idle)).toEqual([{ id: "a", text: "changed" }, c]);
  });

  it("keeps what is being written here, even when it was deleted there", () => {
    expect(withSaved([a, b], [a, b], [{ id: "a", text: "changed" }], () => true)).toEqual([a, b]);
  });

  it("keeps what was added, changed or deleted here while the saved list was on its way", () => {
    const edited = { id: "a", text: "edited here" };
    const added = { id: "c", text: "added here" };
    expect(withSaved([a, b], [edited, added], [a, b], idle)).toEqual([edited, added]);
  });

  it("returns the same list when nothing changed, so that nothing is drawn again", () => {
    const now = [a, b];
    expect(withSaved(now, now, [{ ...a }, { ...b }], idle)).toBe(now);
  });
});
