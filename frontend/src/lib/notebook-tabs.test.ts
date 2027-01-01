import { afterEach, describe, expect, it, vi } from "vitest";

import { arriveAt, CHOOSE, closeSide, closeTab, goToTab, inOrderOfUse, keepReady, keepTabs, MOST_TABS, moveTab, NOTHING, openBeside, openHere, openOn, paperIn, paperTab, separate, showAlone, tabGroups, tabsOf, type Pair } from "./notebook-tabs";

const one = arriveAt({ tabs: ["a", "b", "c"], recent: ["c", "b", "a"], pairs: [] }, "a", null);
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
    const alone = arriveAt(NOTHING, "a", null);
    expect(openOn(alone, "a", "right")).toBe(alone);
  });

  it("closes a side without its tab, and a tab with its side", () => {
    expect(closeSide(two, "a")).toMatchObject({ tabs: ["a", "b", "c"], first: "b", second: null, active: "b" });
    expect(closeTab(two, "b")).toMatchObject({ tabs: ["a", "c"], first: "a", second: null, active: "a" });
    expect(closeTab(two, "c")).toMatchObject({ tabs: ["a", "b"], first: "a", second: "b", active: "b" });
    expect(closeTab(one, "a")).toMatchObject({ tabs: ["b", "c"], first: "b", active: "b" });
    expect(closeTab(arriveAt(NOTHING, "a", null), "a")).toBeNull();
  });

  it("lets the tab that was not used for longest go when there are too many", () => {
    let open = one;
    for (let n = 0; n < MOST_TABS; n++) open = openHere(open, `n${n}`);
    expect(open.tabs).toHaveLength(MOST_TABS);
    expect(open.tabs).not.toContain("c");
    expect(open.tabs).toContain(`n${MOST_TABS - 1}`);
  });

  it("comes back to the side that was in use", () => {
    expect(arriveAt({ tabs: two.tabs, recent: two.recent, pairs: [] }, "a", "b").active).toBe("b");
    expect(arriveAt(NOTHING, "a", "b")).toMatchObject({ tabs: ["a", "b"], active: "a" });
    // After something else, too, if they are still a pair. Otherwise a link leads to the first.
    expect(arriveAt(showAlone(two, "c"), "a", "b").active).toBe("b");
    expect(arriveAt({ ...showAlone(two, "c"), pairs: [] }, "a", "b").active).toBe("a");
  });

  it("shows a paper beside a notebook, and keeps one while the other is switched", () => {
    const [p, q] = [paperTab("p"), paperTab("q")];
    expect([paperIn(p), paperIn("a")]).toEqual(["p", null]);
    const both = openBeside(one, p);
    // The paper goes to the left of what is written about it.
    expect(both).toMatchObject({ tabs: [p, "a", "b", "c"], first: p, second: "a", active: p });
    expect(openHere(both, q)).toMatchObject({ first: q, second: "a", active: q });
    const writing = openHere(both, "a");
    expect(openHere(writing, "b")).toMatchObject({ first: p, second: "b", active: "b" });
    // A citation in the notebook leads to another paper, and the notebook stays in use.
    expect(openBeside(writing, q, "a", true)).toMatchObject({ first: q, second: "a", active: "a" });
    expect(openBeside(openOn(one, p, "right"), q, "a")).toMatchObject({ first: "a", second: q });
  });

  it("shows two papers beside each other, and a third in the place of the one used last", () => {
    const [p, q, r] = ["p", "q", "r"].map(paperTab);
    const both = openBeside(arriveAt({ tabs: [p, "a"], recent: ["a", p], pairs: [] }, p, null), q);
    // The one that was there stays where it was.
    expect(both).toMatchObject({ tabs: [p, q, "a"], first: p, second: q, active: q });
    expect(openHere(both, r)).toMatchObject({ first: p, second: r, active: r });
    expect(openHere(openHere(both, p), r)).toMatchObject({ first: r, second: q, active: r });
    expect(openOn(both, r, "left")).toMatchObject({ tabs: [p, r, q, "a"], first: r, second: q });
    expect(openOn(both, p, "right")).toMatchObject({ first: q, second: p });
    // The same rule for a notebook that was used last.
    const writing = openHere(openBeside(openHere(both, p), "a"), "a");
    expect(writing).toMatchObject({ first: p, second: "a" });
    expect(openHere(writing, q)).toMatchObject({ first: p, second: q });
  });

  it("has a side for the choice of a notebook, without a tab", () => {
    const p = paperTab("p");
    const asking = openBeside(arriveAt({ tabs: [p, "b"], recent: ["b", p], pairs: [] }, p, null), CHOOSE);
    expect(asking).toMatchObject({ tabs: [p, "b"], first: p, second: CHOOSE, active: CHOOSE });
    // Whether from the list there or from a tab, and whichever side is in use.
    for (const next of [openBeside(asking, "a"), openHere(asking, "a"), openHere(openHere(asking, p), "a")]) expect(next).toMatchObject({ tabs: [p, "a", "b"], first: p, second: "a", active: "a" });
    expect(closeSide(asking, CHOOSE)).toMatchObject({ first: p, second: null, active: p });
    // Without its paper there is nothing to choose for.
    expect(closeTab(asking, p)).toMatchObject({ tabs: ["b"], first: "b", second: null });
    expect(keepReady([p, CHOOSE], [p], [p, "b"])).toEqual([p]);
  });

  it("moves a tab to where another is, and a pair together", () => {
    const tabs = (...all: string[]) => ({ tabs: all, pairs: [] });
    expect(moveTab(tabs("a", "b", "c"), "a", "c")).toEqual(["b", "c", "a"]);
    expect(moveTab(tabs("a", "b", "c"), "c", "a")).toEqual(["c", "a", "b"]);
    expect(moveTab(tabs("a", "b"), "a", "a")).toEqual(["a", "b"]);
    const pairs: Pair[] = [["b", "c"]];
    expect(moveTab({ tabs: ["a", "b", "c", "d"], pairs }, "c", "d")).toEqual(["a", "d", "b", "c"]);
    expect(moveTab({ tabs: ["a", "b", "c", "d"], pairs }, "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveTab({ tabs: ["a", "b", "c", "d"], pairs }, "b", "c")).toEqual(["a", "b", "c", "d"]);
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

describe("pairs", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** a beside b, and then c by itself beside nothing. */
  const left = showAlone(two, "c");

  it("joins what is side by side, in its order", () => {
    expect(tabGroups(two)).toEqual([["a", "b"], ["c"]]);
    expect(tabGroups(openOn(two, "a", "right"))).toEqual([["b", "a"], ["c"]]);
  });

  it("brings both back, with the one that was clicked in use", () => {
    expect(left).toMatchObject({ first: "c", second: null, pairs: [["a", "b"]] });
    expect(goToTab(left, "b")).toMatchObject({ first: "a", second: "b", active: "b", pairs: [["a", "b"]] });
  });

  it("keeps several, with each tab in one of them", () => {
    const more = openBeside(left, "d");
    expect(tabGroups(more)).toEqual([["a", "b"], ["c", "d"]]);
    // From one pair to the other, which stays.
    expect(goToTab(more, "a")).toMatchObject({ first: "a", second: "b", pairs: [["c", "d"], ["a", "b"]] });
    // One that is taken out of a pair leaves the other by itself.
    expect(tabGroups(openOn(more, "a", "left"))).toEqual([["a", "d"], ["b"], ["c"]]);
  });

  it("puts a tab by itself in the place of the one used last, which stays open", () => {
    expect(goToTab(two, "c")).toMatchObject({ first: "a", second: "c", tabs: ["a", "c", "b"], pairs: [["a", "c"]] });
  });

  it("separates them, in view or not", () => {
    expect(separate(two, "a")).toMatchObject({ first: "b", second: null, tabs: ["a", "b", "c"], pairs: [] });
    expect(separate(left, "a")).toMatchObject({ first: "c", second: null, pairs: [] });
    expect(closeSide(two, "a").pairs).toEqual([]);
    expect(showAlone(two, "a")).toMatchObject({ first: "a", second: null, pairs: [] });
  });

  it("goes with one of its tabs, and comes back when another tab is closed", () => {
    expect(closeTab(left, "a")).toMatchObject({ first: "c", tabs: ["b", "c"], pairs: [] });
    expect(closeTab(left, "c")).toMatchObject({ first: "a", second: "b", active: "b", tabs: ["a", "b"] });
  });

  it("puts a notebook where one was being chosen, and one dropped on the paper beside it", () => {
    const p = paperTab("p");
    const asking = openBeside(arriveAt({ tabs: [p, "a", "b"], recent: ["a", p], pairs: [["a", "b"]] }, p, null), CHOOSE);
    expect(goToTab(asking, "a")).toMatchObject({ first: p, second: "a", pairs: [[p, "a"]] });
    expect(openOn(asking, "a", "left")).toMatchObject({ first: "a", second: p, active: "a" });
  });

  it("are kept for the next time, unless what was kept makes no sense", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } });
    keepTabs({ ...left });
    const again = async () => (vi.resetModules(), (await import("./notebook-tabs")).openTabs());
    expect((await again()).pairs).toEqual([["a", "b"]]);
    kept.set("intuitread.notebooks.open", JSON.stringify({ tabs: ["a", "b", "c"], recent: [], pairs: [["a", "b"], ["b", "c"], ["c"], ["c", "gone"], 7] }));
    expect(await again()).toEqual({ tabs: ["a", "b", "c"], recent: [], pairs: [["a", "b"]] });
    kept.set("intuitread.notebooks.open", JSON.stringify({ tabs: ["a"], recent: ["a"] }));
    expect(await again()).toEqual({ tabs: ["a"], recent: ["a"], pairs: [] });
  });
});

describe("tabs of one research", () => {
  const near = (id: string) => id.startsWith("x");
  const both = { tabs: ["x1", "y1", "x2", "y2"], recent: ["x2", "x1", "y2", "y1"], pairs: [["y1", "y2"], ["x1", "x2"]] as Pair[] };

  it("leaves out those of another", () => {
    expect(tabsOf(both, near)).toEqual({ tabs: ["x1", "x2"], recent: ["x2", "x1"], pairs: [["x1", "x2"]] });
  });

  it("closes to another of the same research, and keeps the others for later", () => {
    const open = arriveAt({ ...both, pairs: [] }, "x1", null);
    const next = closeTab(open, "x1", near)!;
    expect(next).toMatchObject({ first: "x2", tabs: ["y1", "x2", "y2"] });
    expect(closeTab(next, "x2", near)).toBeNull();
  });
});
