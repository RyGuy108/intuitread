import { describe, expect, it } from "vitest";

import type { CitablePaper } from "./citation";
import { papersInAnswer, referencesCsv } from "./reference-list";

const paper: CitablePaper = {
  title: 'Attention, "again"',
  authors: ["Ann Smith", "{OpenAI}"],
  year: 2020,
  venue: "=Nature",
  doi: "10.1/x",
  arxiv_id: null,
  source_url: null,
  cite_key: "smith2020attention",
};

describe("referencesCsv", () => {
  it("writes one row for each paper, with nothing a spreadsheet would run", () => {
    const [head, row, end] = referencesCsv([paper]).split("\r\n");
    expect(head).toContain("Key,Title,Authors,Year");
    expect(row).toBe(`smith2020attention,"Attention, ""again""",Ann Smith; OpenAI,2020,'=Nature,,,,,article-journal,10.1/x,,https://doi.org/10.1/x`);
    expect(end).toBe("");
  });
});

describe("papersInAnswer", () => {
  it("lists each paper once, in the order the answer comes to it", () => {
    const quotes = [{ paper_id: "a" }, { paper_id: "b" }, { paper_id: "a" }];
    expect(papersInAnswer("One ([B, p. 2](cite:1)), as [C](paper:c) and [A](cite:0), [A](cite:2).", quotes)).toEqual(["b", "c", "a"]);
    expect(papersInAnswer("Nothing cited.", [])).toEqual([]);
  });
});
