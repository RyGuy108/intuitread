import { describe, expect, it } from "vitest";

import type { Passage } from "./api";
import { passageHref, readPassageTarget } from "./passage-link";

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
      back: "/?folder=f&q=self+attention",
    });
  });

  it("goes to the highlighted sentence, not the note on it", () => {
    expect(open(passageHref("p1", { ...passage, kind: "highlight", quote: "The sentence." }, "")).quote).toBe("The sentence.");
  });

  it("goes to a margin note's page only", () => {
    expect(open(passageHref("p1", { ...passage, kind: "note" }, ""))).toEqual({ page: 4, quote: null, back: "/" });
  });

  it("never leads back outside the library", () => {
    expect(readPassageTarget("?back=//evil.example&page=x").back).toBe("/?%2F%2Fevil.example=");
    expect(readPassageTarget("?page=-1").page).toBeNull();
  });
});
