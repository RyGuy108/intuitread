import { describe, expect, it, vi } from "vitest";

import type { Passage } from "./api";
import { changeAddress, besideIn, notebookPassageHref, passageHref, readPassageTarget, sourceHref } from "./passage-link";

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

describe("links to a passage", () => {
  it("carries the page, the sentence and the way back", () => {
    expect(open(passageHref("p1", passage, "folder=f&q=self attention"))).toEqual({
      page: 4,
      quote: "We use attention & more.",
      notebook: null, summary: false,
      back: "/?folder=f&q=self+attention",
      backLabel: "Back to search results",
    });
  });

  it("goes to the highlighted sentence, not the note on it", () => {
    expect(open(passageHref("p1", { ...passage, kind: "highlight", quote: "The sentence." }, "")).quote).toBe("The sentence.");
  });

  it("goes to a margin note's page only", () => {
    expect(open(passageHref("p1", { ...passage, kind: "note" }, ""))).toEqual({ page: 4, quote: null, notebook: null, summary: false, back: "/", backLabel: "Back to library" });
  });

  it("goes from an answer to the sentence it cites, and back to the answer", () => {
    const source = { paper_id: "p1", page_number: 2, page_end: 3, quote: "A claim.", kind: "text" as const, note: "" };
    expect(open(sourceHref(source, "folder=f&ask=1"))).toEqual({
      page: 2,
      quote: "A claim.",
      notebook: null, summary: false,
      back: "/?folder=f&ask=1",
      backLabel: "Back to your question",
    });
    expect(open(sourceHref({ ...source, kind: "summary", page_number: null }, "folder=f&ask=1")).quote).toBeNull();
  });

  it("goes back to the notebook whose citation led here, whichever is open beside the paper", () => {
    const href = notebookPassageHref({ paperId: "p1", page: 3, quote: null }, "n1");
    expect(open(href)).toMatchObject({ page: 3, notebook: "n1", back: "/notebooks/n1", backLabel: "Back to your notebook" });
    expect(readPassageTarget("?back=q%3Dx&notebook=n2")).toMatchObject({ notebook: "n2", backLabel: "Back to search results" });
    expect(readPassageTarget("?notebook=n2")).toMatchObject({ notebook: "n2", back: "/" });
  });

  it("goes back to both notebooks when two were open beside each other", () => {
    const place = { paperId: "p1", page: 3, quote: null };
    const href = notebookPassageHref(place, "n2", { id: "n1", beside: "n2" });
    expect(open(href)).toMatchObject({ notebook: "n2", back: "/notebooks/n1?beside=n2", backLabel: "Back to your notebooks" });
    expect(besideIn("beside=n2", "n1")).toBe("n2");
    for (const search of ["", "beside=", "beside=n1", "beside=//evil.example"]) expect(besideIn(search, "n1")).toBeNull();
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
