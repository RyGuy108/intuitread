import { describe, expect, it, vi } from "vitest";

import type { Passage } from "./api";
import { changeAddress, notebookPassageHref, passageHref, readPassageTarget, screenHref, screenIn, sourceHref } from "./passage-link";
import { CHOOSE, paperTab } from "./notebook-tabs";

const passage: Passage = {
  kind: "text",
  page_number: 4,
  parts: [
    { text: "We use ", hit: false },
    { text: "attention", hit: true },
    { text: " & more.", hit: false },
  ],
  meaning: null,
  quote: null,
  cut_start: false,
  cut_end: false,
};

const open = (href: string) => readPassageTarget(href.slice(href.indexOf("?")));
const at = (href: string) => screenIn(href.split("?")[0], href.split("?")[1] ?? "");

describe("links to a passage", () => {
  it("carries the page, the sentence and the way back", () => {
    expect(open(passageHref("p1", passage, "folder=f&q=self attention"))).toEqual({
      page: 4,
      quote: "We use attention & more.",
      summary: false,
      back: "/?folder=f&q=self+attention",
      backLabel: "Back to search results",
    });
  });

  it("goes to the highlighted sentence, not the note on it", () => {
    expect(open(passageHref("p1", { ...passage, kind: "highlight", quote: "The sentence." }, "")).quote).toBe("The sentence.");
  });

  it("goes to a margin note's page only", () => {
    expect(open(passageHref("p1", { ...passage, kind: "note" }, ""))).toEqual({ page: 4, quote: null, summary: false, back: "/", backLabel: "Back to library" });
  });

  it("goes from an answer to the sentence it cites, and back to the answer", () => {
    const source = { paper_id: "p1", page_number: 2, page_end: 3, quote: "A claim.", kind: "text" as const, note: "" };
    expect(open(sourceHref(source, "folder=f&ask=1"))).toEqual({
      page: 2,
      quote: "A claim.",
      summary: false,
      back: "/?folder=f&ask=1",
      backLabel: "Back to your question",
    });
    expect(open(sourceHref({ ...source, kind: "summary", page_number: null }, "folder=f&ask=1")).quote).toBeNull();
  });

  it("goes from a citation in a notebook to the sentence, with the notebook beside it", () => {
    const href = notebookPassageHref({ paperId: "p1", page: 3, quote: "A claim." }, "n1");
    expect(open(href)).toMatchObject({ page: 3, quote: "A claim." });
    expect(at(href)).toEqual({ first: paperTab("p1"), second: "n1" });
  });

  it("says in the address what is on the screen, on which side", () => {
    const [p, q] = [paperTab("p1"), paperTab("q1")];
    const pairs: Array<[string, string | null, string]> = [
      [p, null, "/papers/p1"],
      [p, "n1", "/papers/p1?notebook=n1"],
      ["n1", null, "/notebooks/n1"],
      ["n1", "n2", "/notebooks/n1?beside=n2"],
      ["n1", p, "/notebooks/n1?paper=p1"],
      [p, q, "/papers/p1?paper=q1"],
    ];
    for (const [first, second, href] of pairs) {
      expect(screenHref(first, second)).toBe(href);
      if (second !== q) expect(at(href)).toEqual({ first, second });
    }
    // What is only being chosen is not in it.
    expect(screenHref(p, CHOOSE)).toBe("/papers/p1");
  });

  it("keeps the way back and the window when something else is shown, but not the place in the last paper", () => {
    expect(screenHref(paperTab("p2"), "n1", "back=q%3Dx&window=1&page=3&quote=x&summary=1&notebook=n9")).toBe("/papers/p2?back=q%3Dx&window=1&notebook=n1");
  });

  it("shows nothing for an address that names nothing, or the same twice", () => {
    for (const path of ["/", "/papers/", "/papers/a%20b", "/notebooks/n1/x"]) expect(screenIn(path, "")).toBeNull();
    for (const search of ["beside=", "beside=n1", "beside=//evil.example"]) expect(screenIn("/notebooks/n1", search)).toEqual({ first: "n1", second: null });
  });

  it("changes only what it is asked to in the address", () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/papers/p1", search: "?window=1&page=3" }, history: { replaceState } });
    changeAddress({ page: null, notebook: "n1" });
    changeAddress({ quote: null });
    expect(replaceState.mock.calls).toEqual([[null, "", "/papers/p1?window=1&notebook=n1"]]);
    vi.unstubAllGlobals();
  });

  it("never leads back outside the library", () => {
    expect(readPassageTarget("?back=//evil.example&page=x").back).toBe("/?%2F%2Fevil.example=");
    expect(readPassageTarget("?page=-1").page).toBeNull();
  });

  it("opens at the reader's own summary when asked", () => {
    expect(readPassageTarget("?summary=1").summary).toBe(true);
  });
});
