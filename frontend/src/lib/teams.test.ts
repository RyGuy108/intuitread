import { expect, test } from "vitest";

import type { PaperInTeam, SharedNote } from "./api";
import { inReadingOrder, personColor, sharedOn, shareOf, teamNotesMarkdown } from "./teams";

const note = (over: Partial<SharedNote>): SharedNote => ({
  id: "s1",
  kind: "highlight",
  note_id: "n1",
  user_id: "ada",
  name: "Ada",
  mine: false,
  can_remove: false,
  kept: false,
  created_at: "2026-12-24T10:00:00Z",
  text: "",
  page_number: null,
  quote: null,
  rects: [],
  y: null,
  question: null,
  replies: [],
  ...over,
});

const place = (notes: SharedNote[]): PaperInTeam => ({
  team_paper: {
    id: "t1",
    folder_id: "f1",
    title: "Sparse Attention",
    authors: ["R. Child", "S. Gray"],
    year: 2019,
    venue: null,
    abstract: null,
    doi: null,
    arxiv_id: "1904.10509",
    source_url: null,
    published_url: null,
    volume: null,
    issue: null,
    page_range: null,
    publisher: null,
    entry_type: null,
    cite_key: null,
    details_source: "arxiv",
    page_count: 10,
    created_at: "2026-12-24T10:00:00Z",
    added_by_name: "Ada",
    has_pdf: true,
    paper_id: "p1",
    why: "",
    notes: notes.length,
    notes_by: [],
  },
  team_name: "Lab",
  folder_name: "Attention",
  can_edit: true,
  notes,
});

test("a person keeps one color", () => {
  expect(personColor("ada")).toBe(personColor("ada"));
  expect(personColor("ada")).toMatch(/^var\(--person-[1-6]\)$/);
});

test("summaries come first, then notes down the paper, then answers", () => {
  const ordered = inReadingOrder([
    note({ id: "answer", kind: "answer" }),
    note({ id: "p3", page_number: 3 }),
    note({ id: "p1 low", kind: "margin_note", page_number: 1, y: 0.8 }),
    note({ id: "p1 high", page_number: 1, rects: [{ x: 0, y: 0.2, w: 1, h: 0.1 }] }),
    note({ id: "summary", kind: "summary" }),
  ]);
  expect(ordered.map((n) => n.id)).toEqual(["summary", "p1 high", "p1 low", "p3", "answer"]);
});

test("only the viewer's own share of a note can be taken back", () => {
  const mine = note({ mine: true });
  expect(shareOf(place([note({ id: "other" }), mine]), "highlight", "n1")).toBe(mine);
  expect(shareOf(place([note({})]), "highlight", "n1")).toBeUndefined();
  expect(shareOf(place([mine]), "summary", "n1")).toBeUndefined();
});

test("a team's notes export together, and papers without any are left out", () => {
  const reply = { id: "r", name: "Bo", mine: true, text: "Agreed.\nSee p. 4.", created_at: "" };
  const text = teamNotesMarkdown("Attention", [
    place([note({ page_number: 2, quote: "a sparse\npattern", text: "Key claim", replies: [reply] })]),
    { ...place([]), team_name: "Empty" },
  ]);
  expect(text).toBe(
    "# Attention\n\n## Sparse Attention\n\nR. Child, S. Gray. 2019. https://arxiv.org/abs/1904.10509\n\n" +
      "**Ada** (highlight, p. 2)\n\n> a sparse\n> pattern\n\nKey claim\n\n- Bo: Agreed.\n  See p. 4.\n",
  );
});

test("says who shared notes on a work", () => {
  const on = { team_paper_id: "t", folder_id: "f", team_name: "Lab", names: ["Bo"], notes: 1 };
  expect(sharedOn(on)).toBe("Bo in Lab shared a note on this");
  expect(sharedOn({ ...on, names: ["Bo", "Cy", "Di"], notes: 4 })).toBe("Bo and 2 others in Lab shared 4 notes on this");
});
