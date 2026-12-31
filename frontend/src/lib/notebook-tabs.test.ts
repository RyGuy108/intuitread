import { describe, expect, it } from "vitest";

import { arriveAt, closeSide, closeTab, inOrderOfUse, keepReady, MOST_TABS, moveTab, openBeside, openHere, openOn, paperIn, paperTab, withoutTab, withUse } from "./notebook-tabs";

const one = arriveAt({ tabs: ["a", "b", "c"], recent: ["c", "b", "a"] }, "a", null);
const two = openBeside(one, "b");

describe("open notebooks", () => {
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

  it("has papers in the same row, which never take a side of the notebook page", () => {
    const paper = paperTab("p");
    expect([paperIn(paper), paperIn("a")]).toEqual(["p", null]);
    const visited = withUse(one, paper);
    expect(visited).toEqual({ tabs: ["a", paper, "b", "c"], recent: ["c", "b", "a", paper] });
    const back = arriveAt(visited, "a", null);
    expect(closeTab(back, "a")).toBeNull();
    expect(withoutTab(back, "a")).toMatchObject({ tabs: [paper, "b", "c"], next: paper });
    expect(openOn(back, "a", "right")).toMatchObject({ first: "b", second: "a" });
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
    const same = ["a", "b"];
    expect(keepReady(same, ["a"], ["a", "b"])).toBe(same);
  });

  it("offers the one used before first, so that the switcher goes back and forth", () => {
    const all = ["x", "a", "b", "c"].map((id) => ({ id }));
    expect(inOrderOfUse(all, one).map(({ id }) => id)).toEqual(["b", "c", "x", "a"]);
  });
});
