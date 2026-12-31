import { describe, expect, it } from "vitest";

import type { TeamReviewPaper } from "./api";
import { callsInWords, inTeamBand, progressOf, teamBandCounts, toFetch } from "./team-review";

const NAMES = new Map([
  ["a", "Ada"],
  ["b", "Bo"],
  ["c", "Cy"],
]);

function paper(calls: Record<string, "keep" | "skip">, over: Partial<TeamReviewPaper> = {}): TeamReviewPaper {
  const said = new Set(Object.values(calls));
  return {
    id: "p",
    title: "Sparse Attention",
    authors: [],
    year: 2019,
    venue: null,
    abstract: null,
    doi: null,
    arxiv_id: null,
    url: null,
    citation_count: null,
    retracted: false,
    sources: [],
    found_by: "search",
    score: 8,
    checked: true,
    reason: "",
    quote: "",
    theme: "",
    decision: calls.a ?? null,
    link: "https://arxiv.org/abs/1904.10509",
    library_paper_id: null, team_notes: [],
    calls: Object.entries(calls).map(([user_id, decision]) => ({ user_id, name: NAMES.get(user_id)!, decision })),
    verdict: said.size > 1 ? "split" : said.has("keep") ? "keep" : said.has("skip") ? "skip" : null,
    assigned: [],
    team_paper_id: null,
    ...over,
  };
}

describe("a team's review", () => {
  it("says who keeps and who skips a paper, and who is still to look", () => {
    expect(callsInWords(paper({ b: "keep" }), NAMES, "a")).toBe("Bo keeps it.");
    expect(callsInWords(paper({ b: "keep", a: "keep", c: "skip" }), NAMES, "a")).toBe("You and Bo keep it. Cy skips it.");
    expect(callsInWords(paper({ a: "skip" }, { assigned: ["a", "b"] }), NAMES, "a")).toBe("You skip it. Waiting for Bo.");
    expect(callsInWords(paper({}, { assigned: ["b", "c"] }), NAMES, "a")).toBe("Waiting for Bo and Cy.");
    // Not before the viewer has decided on a paper that waits for them.
    expect(callsInWords(paper({ b: "keep" }, { assigned: ["a", "b"] }), NAMES, "a")).toBe("");
    expect(callsInWords(paper({}), NAMES, "a")).toBe("");
  });

  it("sorts papers into lists", () => {
    const papers = [
      paper({}, { assigned: ["a"] }),
      paper({ a: "keep" }, { assigned: ["a"], score: 5 }),
      paper({ a: "keep", b: "skip" }),
      paper({}, { score: null }),
    ];
    expect(teamBandCounts(papers, "a")).toEqual({ mine: 1, relevant: 2, related: 1, out: 1, kept: 1, split: 1 });
    // What is handed to someone else is not the viewer's to do.
    expect(inTeamBand(papers[0], "mine", "b")).toBe(false);
  });

  it("counts how far each person is", () => {
    const papers = [paper({ a: "keep" }, { assigned: ["a", "b"] }), paper({}, { assigned: ["a"] }), paper({ a: "skip" })];
    expect(progressOf(papers, "a")).toEqual({ done: 1, total: 2 });
    expect(progressOf(papers, "b")).toEqual({ done: 0, total: 1 });
  });

  it("fetches only what everyone who said something keeps", () => {
    const kept = paper({ a: "keep" });
    const papers = [
      kept,
      paper({ a: "keep", b: "skip" }),
      paper({ a: "keep" }, { team_paper_id: "t" }),
      paper({ a: "keep" }, { link: null }),
    ];
    expect(toFetch(papers)).toEqual([kept]);
  });
});
