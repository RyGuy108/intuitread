import { describe, expect, it } from "vitest";

import { besides, isAlone, linkTarget, paperWindowHref } from "./windows";

const HERE = "http://localhost:3000";
const screen = { left: 0, top: 25, width: 2000, height: 1000 };

describe("linkTarget", () => {
  it("reads the paper and the passage a link names", () => {
    expect(linkTarget("/papers/a1?page=3&quote=We%20show", HERE)).toEqual({ paperId: "a1", notebookId: null, place: { page: 3, quote: "We show" } });
    expect(linkTarget("/papers/a1", HERE)).toEqual({ paperId: "a1", notebookId: null, place: { page: null, quote: null } });
  });

  it("knows the library, and leaves every other link alone", () => {
    expect(linkTarget("/?view=reviews", HERE)).toMatchObject({ paperId: null, notebookId: null });
    expect(linkTarget("/notebooks/n1?window=1", HERE)).toMatchObject({ paperId: null, notebookId: "n1" });
    expect(linkTarget("https://arxiv.org/papers/a1", HERE)).toBeUndefined();
    expect(linkTarget("/api/v1/papers/a1/export.md", HERE)).toBeUndefined();
  });
});

describe("paperWindowHref", () => {
  it("says that the paper has the window to itself, and where to open it", () => {
    const href = paperWindowHref("a1", { page: 2, quote: "a & b" });
    expect(isAlone(href.split("?")[1])).toBe(true);
    expect(linkTarget(href, HERE)?.place).toEqual({ page: 2, quote: "a & b" });
    expect(paperWindowHref("a1")).toBe("/papers/a1?window=1");
  });
});

describe("besides", () => {
  it("takes the half of the screen that this window leaves", () => {
    expect(besides({ left: 0, width: 1000 }, screen)).toEqual({ left: 1000, top: 25, width: 1000, height: 1000 });
    expect(besides({ left: 1000, width: 1000 }, screen).left).toBe(0);
  });

  it("stays on the screen this window is on", () => {
    expect(besides({ left: 2000, width: 2000 }, { ...screen, left: 2000 }).left).toBe(3000);
  });
});
