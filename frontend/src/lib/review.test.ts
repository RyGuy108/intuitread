import { describe, expect, it } from "vitest";

import type { ReviewPaper } from "./api";
import { bandCounts, bandOf, checkResult, grouped, inBand, lines, matching, parseYear, yearRange } from "./review";

const paper = (patch: Partial<ReviewPaper>): ReviewPaper => ({
  id: patch.title ?? "p",
  title: "Sparse attention",
  authors: ["Ada Researcher"],
  year: 2020,
  venue: null,
  abstract: null,
  doi: null,
  arxiv_id: null,
  url: null,
  citation_count: null,
  retracted: false,
  sources: ["openalex"],
  found_by: "search",
  score: 9,
  checked: true,
  reason: "",
  quote: "",
  theme: "",
  decision: null,
  link: null,
  library_paper_id: null, team_notes: [],
  ...patch,
});

describe("review bands", () => {
  it("sorts ratings into relevant, related and screened out", () => {
    expect(bandOf(paper({ score: 7 }))).toBe("relevant");
    expect(bandOf(paper({ score: 6 }))).toBe("related");
    expect(bandOf(paper({ score: 3 }))).toBe("out");
    expect(bandOf(paper({ score: null }))).toBe("out");
  });

  it("counts kept papers whatever their rating", () => {
    const papers = [paper({ score: 9, decision: "keep" }), paper({ score: 2, decision: "keep" }), paper({ score: 5 })];
    expect(bandCounts(papers)).toEqual({ relevant: 1, related: 1, out: 1, kept: 2 });
    expect(papers.filter((p) => inBand(p, "kept"))).toHaveLength(2);
  });
});

describe("matching", () => {
  it("needs every word, in the title, authors, year or note", () => {
    const papers = [
      paper({ title: "Longformer", reason: "Sliding window attention" }),
      paper({ title: "BigBird", year: 2021 }),
    ];
    expect(matching(papers, "window long").map((p) => p.title)).toEqual(["Longformer"]);
    expect(matching(papers, "2021 ada").map((p) => p.title)).toEqual(["BigBird"]);
    expect(matching(papers, "  ")).toHaveLength(2);
  });
});

describe("grouped", () => {
  const papers = [
    paper({ title: "A", theme: "Sparse", year: 2021 }),
    paper({ title: "B", theme: "", year: 2019 }),
    paper({ title: "C", theme: "Sparse", year: null }),
  ];
  const themes = [
    { name: "Sparse", summary: "s" },
    { name: "Empty", summary: "" },
  ];

  it("groups by theme, with the rest last and empty themes left out", () => {
    const groups = grouped(papers, "theme", themes);
    expect(groups.map((g) => [g.name, g.papers.map((p) => p.title)])).toEqual([
      ["Sparse", ["A", "C"]],
      ["Not in a theme", ["B"]],
    ]);
  });

  it("falls back to one list when the review has no themes", () => {
    expect(grouped(papers, "theme", [])).toHaveLength(1);
    expect(grouped([], "relevance", themes)).toEqual([]);
  });

  it("groups by year, newest first", () => {
    expect(grouped(papers, "year", themes).map((g) => g.name)).toEqual(["2021", "2019", "No year"]);
  });
});

describe("form helpers", () => {
  it("describes a year range", () => {
    expect(yearRange(2019, 2024)).toBe("2019 to 2024");
    expect(yearRange(2019, null)).toBe("since 2019");
    expect(yearRange(null, 2024)).toBe("up to 2024");
    expect(yearRange(null, null)).toBe("any year");
  });

  it("reads years and lines", () => {
    expect(parseYear(" 2019 ")).toBe(2019);
    expect(parseYear("19")).toBeNull();
    expect(parseYear("")).toBeNull();
    expect(lines(" a b \n\n c ")).toEqual(["a b", "c"]);
  });
});

describe("first ratings", () => {
  it("lists papers with only a first rating after the checked ones", () => {
    const papers = [paper({ title: "A", checked: false }), paper({ title: "B", score: 8 })];
    const groups = grouped(papers, "relevance", []);
    expect(groups.map((g) => [g.name, g.papers.map((p) => p.title)])).toEqual([
      ["", ["B"]],
      ["First rating only", ["A"]],
    ]);
  });

  it("says what a closer look changed", () => {
    const before = [paper({ title: "A", score: 7, checked: false }), paper({ title: "B", score: 7, checked: false })];
    const [a, b] = before;
    expect(checkResult(before, [{ ...a, score: 5, checked: true }, { ...b, checked: true }])).toBe(
      "Checked 2 papers. 1 moved to Related.",
    );
    expect(checkResult(before, [{ ...a, checked: true }])).toBe("Checked 1 paper. None changed list.");
    expect(checkResult(before, before)).toMatch(/could be checked/);
  });
});
