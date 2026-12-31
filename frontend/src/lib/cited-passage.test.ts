import { describe, expect, it } from "vitest";

import type { KnownReference, WantedWork } from "./api";
import { citationContext, citedEntries, knownNote, markOf, workKey } from "./cited-passage";
import type { LinkReader, LinkTarget, PageLink, TextLine } from "./references";

const size = { width: 100, height: 100 };
const line = (text: string, top: number, left = 0): TextLine => ({ text, left, right: left + text.length, top, bottom: top + 8, height: 8 });
const link = (x: number, y: number, w = 3): PageLink => ({
  rect: { x: x / 100, y: y / 100, w: w / 100, h: 0.09 },
  citation: true,
});
const known = (over: Partial<KnownReference>): KnownReference => ({ paper_id: null, reading_status: null, saved_note: "", cited_by: 0, team_notes: [], ...over });

describe("citationContext", () => {
  const lines = [line("We stack layers and follow", 10), line("each with a norm [1] as in [2].", 20), line("That is all.", 30)];

  it("gives the lines around a citation and where it starts in them", () => {
    const place = citationContext(lines, link(27, 19.5), size)!;
    expect(place.context.slice(place.at)).toBe("[2].\nThat is all.");
  });

  it("takes the line that the link covers most, in its own column", () => {
    const columns = [line("left text [1]", 20), line("right text [7]", 20, 50)];
    const place = citationContext(columns, link(61, 20), size)!;
    expect(place.context.slice(place.at)).toBe("[7]");
    expect(citationContext(lines, link(27, 80), size)).toBeNull();
  });
});

it("reads the entry of each citation, leaving out web links, figures and sections", async () => {
  const cite = link(1, 1);
  const section = link(2, 2);
  const web = { ...link(3, 3), url: "https://example.org" };
  const target = async (of: PageLink): Promise<LinkTarget | null> => (of === cite ? { page: 9, top: 0, text: "[1] A paper" } : { page: 2, top: 0 });
  const reader = { index: { pages: [[cite, web], [section]] }, target } as unknown as LinkReader;
  expect([...(await citedEntries(reader))]).toEqual([[cite, "[1] A paper"]]);
});

it("says what the library knows of a cited work", () => {
  expect(knownNote(known({ paper_id: "a", reading_status: "read", cited_by: 3 }))).toBe(
    "In your library, you have read it. Cited by 3 of your other papers",
  );
  expect(knownNote(known({ cited_by: 1 }))).toBe("Not in your library. Cited by one of your other papers");
  expect(knownNote(known({}))).toBe("Not in your library");
});

it("marks works the reader has, and those that several of their papers cite", () => {
  expect(markOf(known({ paper_id: "a" }))).toBe("owned");
  expect(markOf(known({ cited_by: 2 }))).toBe("shared");
  const on = { team_paper_id: "t", folder_id: "f", team_name: "Lab", names: ["Bo"], notes: 1 };
  expect(markOf(known({ paper_id: "a", team_notes: [on] }))).toBe("team");
  expect(markOf(known({ cited_by: 1 }))).toBeNull();
  expect(markOf(undefined)).toBeNull();
});

it("knows a dismissed work again when another paper spells it differently", () => {
  const work = (title: string) => workKey({ title } as WantedWork);
  expect(work("Long Short-Term Memory")).toBe(work("Long short-term memory."));
});
