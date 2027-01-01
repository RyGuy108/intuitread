/**
 * A record of how a notebook came to be, for an advisor or a committee: what stands behind each
 * claim, the reader's own notes with their dates, and what AI was used for. It is written as a
 * notebook is, so it is copied and downloaded the same way.
 */
import type { JSONContent } from "@tiptap/core";

import type { NotebookAIUse, NotebookSummary, Paper, ReaderNote } from "./api";
import { READING_STATUS } from "./api";
import { taskName } from "./credit-text";
import { NO_CITATIONS, type Works } from "./notebook-citations";
import type { NotebookExport } from "./notebook-export";
import { countWords, eachNode } from "./notebook-schema";
import { claimsIn, type TrailSource } from "./notebook-trail";

export interface RecordParts {
  title: string;
  /** Who wrote it, where there are accounts. */
  name: string | null;
  notebook: Pick<NotebookSummary, "created_at" | "updated_at">;
  doc: JSONContent;
  works: Works;
  papers: Paper[];
  notes: ReaderNote[];
  ai: NotebookAIUse;
  /** How the reader checked what AI told them, in their words. */
  checked: string;
  now: Date;
}

const day = (when: string | Date) => new Date(when).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const days = (first: string, last: string) => (day(first) === day(last) ? day(first) : `${day(first)} to ${day(last)}`);
const count = (number: number, one: string, many = `${one}s`) => `${number.toLocaleString("en-US")} ${number === 1 ? one : many}`;

const words = (text: string, mark?: "bold" | "italic"): JSONContent => ({ type: "text", text, ...(mark && { marks: [{ type: mark }] }) });
const line = (...content: Array<string | JSONContent>): JSONContent => ({
  type: "paragraph",
  content: content.filter((part) => part !== "").map((part) => (typeof part === "string" ? words(part) : part)),
});
const heading = (text: string): JSONContent => ({ type: "heading", attrs: { level: 1 }, content: [words(text)] });
const bullets = (items: JSONContent[][]): JSONContent => ({ type: "bulletList", content: items.map((content) => ({ type: "listItem", content })) });
const table = (head: string[], rows: string[][]): JSONContent => ({
  type: "table",
  content: [
    { type: "tableRow", content: head.map((text) => ({ type: "tableHeader", content: [line(text)] })) },
    ...rows.map((cells) => ({ type: "tableRow", content: cells.map((text) => ({ type: "tableCell", content: [line(text)] })) })),
  ],
});

/** A note's words without the marks that Markdown puts around them. */
const unmarked = (text: string) =>
  text
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(?=\S)(.*?\S)\1/g, "$2")
    .replace(/\s*\n\s*/g, " ")
    .trim();

/** Kept ready in the background; nobody asked anything. */
const UNASKED = new Set(["keep_ready"]);

export function recordOf(parts: RecordParts): NotebookExport {
  const { doc, notes, papers, ai, now } = parts;
  const { sourced, sentences } = claimsIn(doc);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const total = countWords(doc);
  const quoted = [...eachNode(doc)]
    .filter((node) => node.type === "passage")
    .reduce((sum, node) => sum + countWords({ type: "paragraph", content: [words(String(node.attrs?.quote ?? "") || " ")] }), 0);
  const written = sourced.filter((claim) => claim.sentence);

  const behind = (source: TrailSource): JSONContent[] => {
    const note = source.noteId ? byId.get(source.noteId) : undefined;
    const quote = source.quote || note?.quote || "";
    const cite: JSONContent = { type: "citation", attrs: { ...source, object: null } };
    const passage = quote
      ? line(`“${quote}” `, cite)
      : line(cite, source.object ? ` ${source.object}` : source.noteId || source.sourceId ? "" : " Cited without a passage.");
    if (!note) return [passage];
    const text = unmarked(note.text);
    const changed = day(note.updated_at) === day(note.created_at) ? "" : `, changed ${day(note.updated_at)}`;
    return [passage, line(words(text ? `My note, ${day(note.created_at)}${changed}: ` : `Highlighted ${day(note.created_at)}`, "italic"), text)];
  };

  const uses = new Map<string, number>();
  for (const { sources } of sourced) for (const { paperId } of sources) if (paperId) uses.set(paperId, (uses.get(paperId) ?? 0) + 1);
  const read = papers.filter((paper) => uses.has(paper.id));

  const asked = (list: NotebookAIUse["papers"], where: string) =>
    list.filter((use) => !UNASKED.has(use.task)).map((use) => [taskName(use.task), where, String(use.times), days(use.first, use.last), use.models.join(", ")]);
  const rows = [
    ...asked(ai.papers, "On papers cited here"),
    ...(ai.questions && ai.first_question && ai.last_question
      ? [["Questions asked beside this notebook", "This notebook", String(ai.questions), days(ai.first_question, ai.last_question), ""]]
      : []),
    ...asked(ai.elsewhere, "Elsewhere in the library"),
  ];

  const content: JSONContent[] = [
    line(
      [
        `Prepared ${day(now)}${parts.name ? ` by ${parts.name}` : ""} with IntuitRead.`,
        `The notebook was started ${day(parts.notebook.created_at)} and last changed ${day(parts.notebook.updated_at)}.`,
        `It has ${count(total, "word")}${quoted ? `, ${quoted.toLocaleString("en-US")} of them quoted passages` : ""}.`,
        `${written.length.toLocaleString("en-US")} of its ${count(sentences, "sentence")} cite a source.`,
      ].join(" "),
    ),
    heading("What this record can and can’t show"),
    bullets(
      [
        "It lists the sources behind the writing, the notes made on them, and the AI use that IntuitRead has on record.",
        "One AI feature in IntuitRead writes in a notebook, when the author asks: Find answers fills empty cells of an evidence table, each with a sentence quoted from the paper. It is counted above as “Evidence tables”. The author can still copy words from an answer and paste them in, and this record can’t tell.",
        "It can’t tell whether text was written elsewhere, by a person or an AI tool, and pasted in. AI used outside IntuitRead, including an AI app connected to it, isn’t listed.",
        "Notes, papers and conversations that were deleted are missing. The author can edit this document after downloading it.",
      ].map((text) => [line(text)]),
    ),
    heading("What stands behind each claim"),
    ...(sourced.length
      ? sourced.flatMap(({ sentence, sources }) => [line(words(sentence || "Quoted by itself", sentence ? "bold" : "italic")), bullets(sources.map(behind))])
      : [line("Nothing in this notebook cites a source yet.")]),
    ...(read.length
      ? [
          heading("Papers from the library"),
          table(
            ["Paper", "Added", "Reading", "Highlights", "Written notes", "Cited here"],
            read.map((paper) => {
              const own = notes.filter((note) => note.paper_id === paper.id);
              return [
                paper.title,
                day(paper.created_at),
                READING_STATUS[paper.reading_status],
                String(own.filter((note) => note.kind === "highlight").length),
                String(own.filter((note) => note.text.trim()).length),
                String(uses.get(paper.id)),
              ];
            }),
          ),
        ]
      : []),
    heading("What AI was used for"),
    ...(rows.length
      ? [
          table(["What", "Where", "Times", "When", "Model"], rows),
          ...(asked(ai.elsewhere, "").length ? [line("“Elsewhere in the library” counts everything of that kind since this notebook was started, which may have been for other work.")] : []),
        ]
      : [line("IntuitRead has no AI use on record for this notebook or the papers it cites.")]),
    ...(parts.checked.trim() ? [heading("How the AI’s answers were checked"), ...parts.checked.trim().split(/\n+/).map((text) => line(text))] : []),
  ];
  return {
    title: `How “${parts.title.trim() || "Untitled notebook"}” was written`,
    doc: { type: "doc", content },
    // Each citation in its plain form, which needs no list of references.
    cites: NO_CITATIONS,
    works: parts.works,
    pictures: new Map(),
  };
}
