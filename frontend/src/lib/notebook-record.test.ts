import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";

import type { Paper, ReaderNote } from "./api";
import { toHtml, toMarkdown } from "./notebook-export";
import { recordOf, type RecordParts } from "./notebook-record";

const WORK = { title: "Attention", authors: ["Ashish Vaswani"], year: 2017 };
const cite = (attrs: object): JSONContent => ({
  type: "citation",
  attrs: { paperId: null, sourceId: null, page: null, pageEnd: null, quote: "", object: null, noteId: null, noteKind: null, work: WORK, ...attrs },
});
const text = (words: string): JSONContent => ({ type: "text", text: words });
const DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Background.")] },
    { type: "paragraph", content: [text("Attention is enough "), cite({ paperId: "p", page: 2, noteId: "n" }), text(". I think so.")] },
    { type: "passage", attrs: { paperId: "p", page: 3, quote: "four more words here", noteId: null, work: WORK } },
  ],
};
const NOTE = { id: "n", kind: "highlight", paper_id: "p", page_number: 2, quote: "based solely on attention", text: "Check <b>this</b>\nin **[[Highway networks]]** and 2 * 3 * 4", created_at: "2026-12-01T12:00:00", updated_at: "2026-12-03T12:00:00" } as ReaderNote;
const PAPER = { id: "p", title: "Attention", reading_status: "read", created_at: "2026-11-01T12:00:00" } as Paper;
const NO_AI = { papers: [], elsewhere: [], questions: 0, first_question: null, last_question: null };
const PARTS: RecordParts = {
  title: "Related work",
  name: "Dana",
  notebook: { created_at: "2026-12-01T12:00:00", updated_at: "2026-12-05T12:00:00" },
  doc: DOC,
  works: new Map(),
  papers: [PAPER, { ...PAPER, id: "other", title: "Not cited" }],
  notes: [NOTE],
  ai: NO_AI,
  checked: "",
  now: new Date("2026-12-06T12:00:00"),
};

describe("the record of a notebook", () => {
  it("shows what stands behind each claim, with the reader's dated notes", () => {
    const made = toMarkdown(recordOf(PARTS));
    expect(made).toContain("# How “Related work” was written");
    expect(made).toContain("Prepared Dec 6, 2026 by Dana with IntuitRead.");
    expect(made).toContain("It has 11 words, 4 of them quoted passages. 1 of its 2 sentences cite a source.");
    expect(made).toContain("**Attention is enough.**");
    expect(made).toMatch(/“based solely on attention” \(Vaswani.*2017.*2\)/);
    expect(made).toContain("*My note, Dec 1, 2026, changed Dec 3, 2026:* Check");
    expect(made).toContain("| Attention | Nov 1, 2026 | Read | 1 | 1 | 2 |");
    expect(made).not.toContain("Not cited");
    expect(made).toContain("no AI use on record");
    expect(toHtml(recordOf(PARTS))).toContain("Check &lt;b&gt;this&lt;/b&gt; in Highway networks and 2 * 3 * 4");
  });

  it("says what AI was used for, how often and when", () => {
    const use = { task: "question", times: 3, models: ["m"], first: "2026-12-01T12:00:00", last: "2026-12-02T12:00:00" };
    const ai = { papers: [use, { ...use, task: "keep_ready" }], elsewhere: [{ ...use, task: "review", times: 1 }], questions: 2, first_question: use.first, last_question: use.first };
    const made = toMarkdown(recordOf({ ...PARTS, ai, checked: "I read each passage.\n\nTwo were wrong." }));
    expect(made).toContain("| Questions | On papers cited here | 3 | Dec 1, 2026 to Dec 2, 2026 | m |");
    expect(made).toContain("| Questions asked beside this notebook | This notebook | 2 | Dec 1, 2026 |");
    expect(made).toContain("| Literature reviews | Elsewhere in the library | 1 |");
    expect(made).toContain("may have been for other work");
    expect(made).not.toContain("Keeping the paper ready");
    expect(made).toContain("I read each passage.\n\nTwo were wrong.");
  });

  it("says so when nothing is cited", () => {
    expect(toMarkdown(recordOf({ ...PARTS, doc: { type: "doc", content: [{ type: "paragraph" }] }, title: " " }))).toContain("Nothing in this notebook cites a source yet.");
  });
});
