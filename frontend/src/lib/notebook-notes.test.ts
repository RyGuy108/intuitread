import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReaderNote } from "./api";
import { byFolder, countTags, filterNotes, keepFilter, keyWords, markShared, NO_FILTER, NOTHING_WRITTEN, readFilter, relevantNotes, searchNotes, type NoteContext, within, type NoteFilter } from "./notebook-notes";
import type { WordMeanings } from "./word-meanings";

const note = (id: string, more: Partial<ReaderNote> = {}): ReaderNote => ({
  id,
  kind: "highlight",
  paper_id: "p1",
  page_number: 1,
  quote: "",
  text: "",
  color: "yellow",
  tags: [],
  created_at: `2026-12-0${id}T00:00:00Z`,
  updated_at: `2026-12-0${id}T00:00:00Z`,
  ...more,
});

const paper = (id: string, title: string, folder_id: string | null) => ({ id, title, authors: ["Ann Smith"], year: 2020, folder_id });
const context: NoteContext = {
  papers: new Map([
    ["p1", paper("p1", "Zebras", "inner")],
    ["p2", paper("p2", "Apples", null)],
  ]),
  folders: [
    { id: "outer", parent_id: null },
    { id: "inner", parent_id: "outer" },
  ],
  used: new Set(["2"]),
  now: Date.parse("2026-12-05T00:00:00Z"),
};
const notes = [
  note("1", { quote: "Attention weights", tags: ["Critiques"], page_number: 7 }),
  note("2", { quote: "Masked tokens", text: "Why 15%?", color: "green" }),
  note("3", { kind: "margin", text: "Check the énergie bill", color: null, tags: ["critiques", "cost"], paper_id: "p2" }),
];
const found = (filter: Partial<NoteFilter>) => filterNotes(notes, { ...NO_FILTER, ...filter }, context).map(({ id }) => id);

describe("filterNotes", () => {
  it("widens within one sort of choice and narrows across sorts", () => {
    expect(found({})).toEqual(["3", "2", "1"]);
    expect(found({ kinds: ["margin", "annotation"] })).toEqual(["3", "2"]);
    expect(found({ kinds: ["margin", "annotation"], papers: ["p1"] })).toEqual(["2"]);
    expect(found({ tags: ["critiques"] })).toEqual(["3", "1"]);
    expect(found({ colors: ["green"] })).toEqual(["2"]);
  });

  it("takes in the folders inside a folder", () => {
    expect(found({ folders: ["outer"] })).toEqual(["2", "1"]);
    expect(found({ folders: ["outer"], papers: ["p2"] })).toEqual(["3", "2", "1"]);
  });

  it("knows what is used, how old it is, and the orders", () => {
    expect(found({ used: "unused" })).toEqual(["3", "1"]);
    expect(found({ used: "used" })).toEqual(["2"]);
    expect(found({ days: 3 })).toEqual(["3", "2"]);
    expect(found({ sort: "oldest" })).toEqual(["1", "2", "3"]);
    expect(found({ sort: "paper" })).toEqual(["3", "2", "1"]);
  });
});

/** Meanings in two directions: money, and everything else. */
const meanings = {
  vector: (text: string) => new Float32Array(/cost|price|bill/i.test(text) ? [1, 0] : [0, 1]),
} as unknown as WordMeanings;

describe("searchNotes", () => {
  const search = (q: string, using: WordMeanings | null = null) => {
    const { exact, close } = searchNotes(notes, q, context.papers, using);
    return [exact.map(({ id }) => id), close.map(({ id }) => id)];
  };

  it("finds every word, in the note, its tags or its paper, whatever the accents", () => {
    expect(search("ENERGIE check")).toEqual([["3"], []]);
    expect(search("smith critiques")).toEqual([["1", "3"], []]);
    expect(search("apples")).toEqual([["3"], []]);
    expect(search("")).toEqual([["1", "2", "3"], []]);
  });

  it("adds what is close in meaning after the words themselves", () => {
    expect(search("price", meanings)).toEqual([[], ["3"]]);
    expect(search("pr", meanings)).toEqual([[], []]);
  });
});

describe("relevantNotes", () => {
  const near = (paragraph: string, more = {}) => relevantNotes(notes, { ...NOTHING_WRITTEN, paragraph, ...more }, null);

  it("says which words a note shares with the writing", () => {
    expect(near("Dropout at random")).toEqual([]);
    expect(near("The weights of attention are not reasons")).toEqual([{ note: notes[0], good: true, shared: ["weights", "attention"] }]);
  });

  it("goes by the selection alone when there is one, and is empty rather than padded", () => {
    expect(near("The weights of attention", { selection: "masked tokens" }).map(({ note }) => note.id)).toEqual(["2"]);
    expect(near("")).toEqual([]);
    expect(near("Nothing here is related")).toEqual([]);
  });

  it("does not list a note for the research question or the heading alone while something else is written", () => {
    expect(near("The soup needs salt", { question: "Do attention weights explain?", heading: "Masked tokens" })).toEqual([]);
    expect(near("", { question: "Do attention weights explain?" }).map(({ note }) => note.id)).toEqual(["1"]);
  });

  it("finds a note for one point of a long paragraph", () => {
    const long = "We bought lamps, chairs, tables and seven carpets yesterday. Masked tokens were drawn first. Every window of the building faces north towards mountains.";
    expect(near(long).map(({ note }) => note.id)).toEqual(["2"]);
  });
});

describe("countTags", () => {
  it("counts a tag once however it is written", () => {
    expect(countTags(notes)).toEqual([
      ["Critiques", 2],
      ["cost", 1],
    ]);
  });
});

describe("the filter a notebook was left with", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("comes back, and anything unreadable is no filter", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) } });
    keepFilter("n", { ...NO_FILTER, tags: ["cost"] });
    expect(readFilter("n").tags).toEqual(["cost"]);
    expect(readFilter("other")).toEqual(NO_FILTER);
    saved.set("intuitread.notebook.filter.n", '{"tags":"cost"}');
    expect(readFilter("n")).toEqual(NO_FILTER);
  });
});

describe("the words a passage shares with what is looked for", () => {
  it("are marked in whatever form they stand", () => {
    const parts = markShared("Models verify; the modeling is slow.", keyWords("modeled to verify"));
    expect(parts.map(({ text }) => text).join("")).toBe("Models verify; the modeling is slow.");
    expect(parts.filter(({ hit }) => hit).map(({ text }) => text)).toEqual(["Models", "verify", "modeling"]);
  });
});

describe("the notes of the folders in use", () => {
  it("come folder by folder, and within each in the order they had", () => {
    const order = (folders: string[]) => byFolder(notes, context.papers, folders).map(({ id }) => id);
    expect(order(["inner", "outer"])).toEqual(["1", "2", "3"]);
    const papers = new Map([...context.papers, ["p2", paper("p2", "Apples", "outer")] as const]);
    expect(byFolder(notes, papers, ["outer", "inner"]).map(({ id }) => id)).toEqual(["3", "1", "2"]);
  });

  it("are not hidden by a filter for a paper or a folder that is no longer among them", () => {
    const filter = { ...NO_FILTER, papers: ["p1", "p2", "gone"], folders: ["inner", "outer"], tags: ["cost"] };
    expect(within(filter, context.papers, new Set(["inner"]))).toEqual({ ...filter, papers: ["p1"], folders: ["inner"] });
    expect(within(filter, context.papers, new Set([null]))).toEqual({ ...filter, papers: ["p2"], folders: [] });
  });
});
