import { describe, expect, it } from "vitest";

import { arriveAt, CHOOSE, closeSide, closeTab, inOrderOfUse, keepReady, MOST_TABS, moveTab, openBeside, openHere, openOn, paperIn, paperTab } from "./notebook-tabs";

const one = arriveAt({ tabs: ["a", "b", "c"], recent: ["c", "b", "a"] }, "a", null);
const two = openBeside(one, "b");

describe("what is on screen", () => {
  it("opens a notebook in a tab next to the one in use, or goes to its tab", () => {
    expect(openHere(one, "d")).toMatchObject({ tabs: ["a", "d", "b", "c"], first: "d", second: null, active: "d" });
    expect(openHere(one, "c")).toMatchObject({ tabs: ["a", "b", "c"], first: "c", recent: ["b", "a", "c"] });
  });

  it("changes only the side in use when two are in view", () => {
    expect(two).toMatchObject({ first: "a", second: "b", active: "b" });
    expect(openHere(two, "c")).toMatchObject({ first: "a", second: "c", active: "c" });
    expect(openHere(two, "a")).toMatchObject({ first: "a", second: "b", active: "a" });
    expect(openBeside(two, "c")).toMatchObject({ first: "c", second: "b", active: "c" });
  });

  it("never shows the same notebook on both sides", () => {
    expect(openBeside(one, "a")).toMatchObject({ first: "a", second: null });
    expect(openOn(two, "b", "left")).toMatchObject({ first: "b", second: "a" });
    expect(openOn(two, "c", "right")).toMatchObject({ first: "a", second: "c" });
    // The one in view, put to the right: what was used before it takes the left.
    expect(openOn(one, "a", "right")).toMatchObject({ first: "b", second: "a" });
    const alone = arriveAt({ tabs: [], recent: [] }, "a", null);
    expect(openOn(alone, "a", "right")).toBe(alone);
  });

  it("closes a side without its tab, and a tab with its side", () => {
    expect(closeSide(two, "a")).toMatchObject({ tabs: ["a", "b", "c"], first: "b", second: null, active: "b" });
    expect(closeTab(two, "b")).toMatchObject({ tabs: ["a", "c"], first: "a", second: null, active: "a" });
    expect(closeTab(two, "c")).toMatchObject({ tabs: ["a", "b"], first: "a", second: "b", active: "b" });
    expect(closeTab(one, "a")).toMatchObject({ tabs: ["b", "c"], first: "b", active: "b" });
    expect(closeTab(arriveAt({ tabs: [], recent: [] }, "a", null), "a")).toBeNull();
  });

  it("lets the tab that was not used for longest go when there are too many", () => {
    let open = one;
    for (let n = 0; n < MOST_TABS; n++) open = openHere(open, `n${n}`);
    expect(open.tabs).toHaveLength(MOST_TABS);
    expect(open.tabs).not.toContain("c");
    expect(open.tabs).toContain(`n${MOST_TABS - 1}`);
  });

  it("comes back to the side that was in use", () => {
    expect(arriveAt({ tabs: two.tabs, recent: two.recent }, "a", "b").active).toBe("b");
    expect(arriveAt({ tabs: [], recent: [] }, "a", "b")).toMatchObject({ tabs: ["a", "b"], active: "a" });
  });

  it("shows a paper beside a notebook, and keeps one while the other is switched", () => {
    const [p, q] = [paperTab("p"), paperTab("q")];
    expect([paperIn(p), paperIn("a")]).toEqual(["p", null]);
    const both = openBeside(one, p);
    // The paper goes to the left of what is written about it.
    expect(both).toMatchObject({ tabs: ["a", p, "b", "c"], first: p, second: "a", active: p });
    expect(openHere(both, q)).toMatchObject({ first: q, second: "a", active: q });
    const writing = openHere(both, "a");
    expect(openHere(writing, "b")).toMatchObject({ first: p, second: "b", active: "b" });
    // A citation in the notebook leads to another paper, and the notebook stays in use.
    expect(openBeside(writing, q, "a", true)).toMatchObject({ first: q, second: "a", active: "a" });
    expect(openBeside(openOn(one, p, "right"), q, "a")).toMatchObject({ first: "a", second: q });
  });

  it("shows two papers beside each other, and a third in the place of the one used last", () => {
    const [p, q, r] = ["p", "q", "r"].map(paperTab);
    const both = openBeside(arriveAt({ tabs: [p, "a"], recent: ["a", p] }, p, null), q);
    // The one that was there stays where it was.
    expect(both).toMatchObject({ tabs: [p, q, "a"], first: p, second: q, active: q });
    expect(openHere(both, r)).toMatchObject({ first: p, second: r, active: r });
    expect(openHere(openHere(both, p), r)).toMatchObject({ first: r, second: q, active: r });
    expect(openOn(both, r, "left")).toMatchObject({ tabs: [p, q, r, "a"], first: r, second: q });
    expect(openOn(both, p, "right")).toMatchObject({ first: q, second: p });
    // The same rule for a notebook that was used last.
    const writing = openHere(openBeside(openHere(both, p), "a"), "a");
    expect(writing).toMatchObject({ first: p, second: "a" });
    expect(openHere(writing, q)).toMatchObject({ first: p, second: q });
  });

  it("has a side for the choice of a notebook, without a tab", () => {
    const p = paperTab("p");
    const asking = openBeside(arriveAt({ tabs: [p, "b"], recent: ["b", p] }, p, null), CHOOSE);
    expect(asking).toMatchObject({ tabs: [p, "b"], first: p, second: CHOOSE, active: CHOOSE });
    // Whether from the list there or from a tab, and whichever side is in use.
    for (const next of [openBeside(asking, "a"), openHere(asking, "a"), openHere(openHere(asking, p), "a")]) expect(next).toMatchObject({ tabs: [p, "a", "b"], first: p, second: "a", active: "a" });
    expect(closeSide(asking, CHOOSE)).toMatchObject({ first: p, second: null, active: p });
    // Without its paper there is nothing to choose for.
    expect(closeTab(asking, p)).toMatchObject({ tabs: ["b"], first: "b", second: null });
    expect(keepReady([p, CHOOSE], [p], [p, "b"])).toEqual([p]);
  });

  it("moves a tab to where another is", () => {
    expect(moveTab(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(moveTab(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(moveTab(["a", "b"], "a", "a")).toEqual(["a", "b"]);
  });

  it("keeps some ready without changing their order, and always those in view", () => {
    expect(keepReady(["a", "b"], ["c"], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    expect(keepReady(["a", "b", "c", "d"], ["a", "e"], ["a", "b", "c", "d", "e"])).toEqual(["a", "c", "d", "e"]);
    expect(keepReady(["a", "b"], ["a"], ["a"])).toEqual(["a"]);
    // A paper takes much more to keep, and comes back to its place anyway.
    expect(keepReady([paperTab("p"), "a"], ["a", paperTab("q")], ["a", paperTab("p"), paperTab("q")])).toEqual(["a", paperTab("q")]);
    const same = ["a", "b"];
    expect(keepReady(same, ["a"], ["a", "b"])).toBe(same);
  });

  it("offers the one used before first, so that the switcher goes back and forth", () => {
    const all = ["x", "a", "b", "c"].map((id) => ({ id }));
    expect(inOrderOfUse(all, one).map(({ id }) => id)).toEqual(["b", "c", "x", "a"]);
  });
});
