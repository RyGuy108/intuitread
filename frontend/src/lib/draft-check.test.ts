import { describe, expect, it } from "vitest";

import type { ClaimEvidence, DraftClaim, DraftVerdict } from "./api";
import { claimGroups, evidenceLabel, isLatex, missingWorks } from "./draft-check";

const claim = (number: number, verdict: DraftVerdict, more: Partial<DraftClaim> = {}): DraftClaim => ({
  number,
  text: `Claim ${number}.`,
  section: "Introduction",
  verdict,
  failed: false,
  note: "",
  cites: [],
  evidence: [],
  ...more,
});

const evidence = (stance: ClaimEvidence["stance"], cited: boolean): ClaimEvidence => ({
  stance,
  cited,
  paper_id: "p",
  title: "A Paper",
  authors: [],
  year: 2020,
  quote: "Words.",
  page_number: 3,
  page_end: null,
});

const work = (label: string, unread: "not_in_library" | "no_text" | null = null) => ({ label, paper_id: null, title: "", unread });

describe("claimGroups", () => {
  const claims = [
    claim(1, "supported"),
    claim(2, "no_source"),
    claim(4, "differs", { section: "Results" }),
    claim(7, "supported", { section: "Introduction" }),
  ];

  it("puts what is most worth a look first and leaves out what is supported", () => {
    expect(claimGroups(claims, "look").map((g) => [g.key, g.claims.map((c) => c.number)])).toEqual([
      ["differs", [4]],
      ["no_source", [2]],
    ]);
    expect(claimGroups(claims, "supported").map((g) => g.claims.length)).toEqual([2]);
  });

  it("keeps the order of the draft, by section", () => {
    expect(claimGroups(claims, "all").map((g) => [g.title, g.claims.map((c) => c.number)])).toEqual([
      ["Introduction", [1, 2]],
      ["Results", [4]],
      ["Introduction", [7]],
    ]);
  });
});

it("labels a quote only when its group does not say it", () => {
  const cites = [work("[1]")];
  expect(evidenceLabel(claim(1, "supported", { cites }), evidence("supports", true))).toBe("");
  expect(evidenceLabel(claim(1, "not_found", { cites }), evidence("supports", false))).toContain("don’t cite");
  expect(evidenceLabel(claim(1, "differs", { cites }), evidence("supports", true))).toBe("Backs it");
  expect(evidenceLabel(claim(1, "uncited"), evidence("supports", false))).toBe("");
});

it("lists each missing work once", () => {
  const cites = [work("Bee 2020", "not_in_library"), work("Cee 2019", "no_text")];
  expect(missingWorks([claim(1, "unchecked", { cites }), claim(2, "unchecked", { cites })])).toEqual(["Bee 2020"]);
});

it("knows LaTeX by its citations", () => {
  expect(isLatex("As shown \\citep[see][]{bee}.")).toBe(true);
  expect(isLatex("As shown (Bee, 2020), costs $5\\%.")).toBe(false);
});
