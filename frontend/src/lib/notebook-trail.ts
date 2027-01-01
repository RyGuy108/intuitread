/**
 * What stands behind a sentence of a notebook: its citations, or the passage or figure the caret is
 * on. And the way back: which places in the notebooks a highlight or a note was used in. Read from
 * the document itself, without AI.
 */
import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as DocNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";

import type { NotebookUse } from "./api";
import { headingOf, wordsIn } from "./notebook-links";
import { wordsInLine, type CitationAttrs, type FigureAttrs, type NotebookLinkAttrs, type PassageAttrs } from "./notebook-schema";

/** One thing behind a sentence, whichever kind of node it is. */
export type TrailSource = Pick<CitationAttrs, "paperId" | "sourceId" | "page" | "pageEnd" | "quote" | "object" | "noteId" | "noteKind" | "work">;

export interface Trail {
  /** The sentence the caret is in; "" on a passage or a figure, which stand by themselves. */
  sentence: string;
  sources: TrailSource[];
}
export const NO_TRAIL: Trail = { sentence: "", sources: [] };

const ENDS = /(?<=[.!?…])["”’)\]]*\s+(?=\S)/g;
/** Stands where a citation is, as one character, so that places in the text are places in the line. */
const CITED = "\ufffc";
/** Any other thing within a line, such as an equation. */
const OTHER = "\ufffd";
/** A link to another notebook, or a reference to something in this one. */
const LINK = "\ufffe";
const SIGNS: Record<string, string> = { citation: CITED, notebookLink: LINK, ownRef: LINK };

/** "Vaswani et al. show", "e.g. attention", "Fig. 2", "J. Ba": the full stop ends no sentence. */
const SHORTENED = /\b(?:et al|e\.g|i\.e|cf|vs|resp|approx|[Ff]igs?|[Ee]qs?|[Ss]ecs?|no|pp?|[A-Z])\.$/;

/** Where each sentence of a line starts and ends. A citation after the full stop belongs to what it follows. */
export function sentencesIn(line: string): Array<[number, number]> {
  const starts = [0];
  for (const match of line.matchAll(ENDS)) {
    const from = match.index + match[0].length;
    if (SHORTENED.test(line.slice(0, match.index)) || /\p{Ll}/u.test(line[from])) continue;
    const after = new RegExp(`^(?:${CITED}\\s*)+`).exec(line.slice(from));
    const start = from + (after?.[0].length ?? 0);
    if (start < line.length) starts.push(start);
  }
  return starts.map((start, index) => [start, starts[index + 1] ?? line.length]);
}

/** The sentence around a place in a line. */
export function sentenceAt(line: string, at: number): [number, number] {
  const all = sentencesIn(line);
  return all.findLast(([from]) => from <= at) ?? all[0];
}

/** Each link, and each reference to a figure, is one character in a line, and its words in the sentence. */
const withLinks = (text: string, links: JSONContent[]) => text.replace(/\ufffe/g, () => wordsInLine(links.shift()!)!);

/** A sentence as it reads, without its citations. */
const said = (text: string) =>
  text
    .replace(/[\ufffc\ufffd]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();

const distinct = (sources: TrailSource[]): TrailSource[] => {
  const seen = new Set<string>();
  return sources.filter((source) => !seen.has(sourceKey(source)) && seen.add(sourceKey(source)));
};

const TEXTBLOCKS = new Set(["paragraph", "heading", "codeBlock"]);

export interface Claims {
  /** Every sentence, passage and figure with something behind it, in the order it is read. */
  sourced: Trail[];
  /** How many sentences there are, headings and code left out. */
  sentences: number;
}

/** What stands behind each sentence of a whole notebook. */
export function claimsIn(doc: JSONContent): Claims {
  const sourced: Trail[] = [];
  let sentences = 0;
  const walk = (node: JSONContent) => {
    if (node.type === "passage" || node.type === "figure") sourced.push({ sentence: "", sources: [sourceOf(node.attrs ?? {})] });
    else if (!TEXTBLOCKS.has(node.type ?? "")) node.content?.forEach(walk);
    else if (node.type === "paragraph") {
      const inside = node.content ?? [];
      const text = inside.map((child) => (child.type === "text" ? (child.text ?? "") : (SIGNS[child.type ?? ""] ?? OTHER))).join("");
      const cites = inside.filter((child) => child.type === "citation").map((child) => sourceOf(child.attrs ?? {}));
      const links = inside.filter((child) => SIGNS[child.type ?? ""] === LINK);
      for (const [from, to] of sentencesIn(text)) {
        const part = withLinks(text.slice(from, to), links);
        const sources = cites.splice(0, part.split(CITED).length - 1);
        if (/[\p{L}\p{N}]/u.test(part)) sentences += 1;
        if (sources.length) sourced.push({ sentence: said(part), sources: distinct(sources) });
      }
    }
  };
  walk(doc);
  return { sourced, sentences };
}

const NAMES = new Set(["citation", "passage", "figure"]);

function sourceOf(attrs: Partial<CitationAttrs & PassageAttrs & FigureAttrs>): TrailSource {
  return {
    paperId: attrs.paperId || null,
    sourceId: attrs.sourceId ?? null,
    page: attrs.page ?? null,
    pageEnd: attrs.pageEnd ?? null,
    quote: attrs.quote || null,
    object: attrs.object || attrs.label || null,
    noteId: attrs.noteId ?? null,
    noteKind: attrs.noteKind ?? null,
    work: attrs.work ?? null,
  };
}

export function trailAt(editor: Editor): Trail {
  const { selection } = editor.state;
  if (selection instanceof NodeSelection && NAMES.has(selection.node.type.name) && selection.node.isBlock) {
    return { sentence: "", sources: [sourceOf(selection.node.attrs)] };
  }
  const { $from } = selection;
  const line = $from.parent;
  if (!line.isTextblock || line.type.name === "codeBlock") return NO_TRAIL;
  let text = "";
  line.forEach((node) => (text += node.isText ? node.text : (SIGNS[node.type.name] ?? OTHER).repeat(node.nodeSize)));
  const [from, to] = sentenceAt(text, $from.parentOffset);
  const sources: TrailSource[] = [];
  const links: JSONContent[] = [];
  line.forEach((node, offset) => {
    if (node.type.name === "citation" && offset >= from && offset < to) sources.push(sourceOf(node.attrs));
    if (SIGNS[node.type.name] === LINK && offset >= from && offset < to) links.push({ type: node.type.name, attrs: node.attrs });
  });
  // Citing the same place twice in a sentence is one source.
  return { sentence: said(withLinks(text.slice(from, to), links)), sources: distinct(sources) };
}

export const sourceKey = ({ paperId, sourceId, page, quote, object, noteId }: TrailSource): string =>
  JSON.stringify([paperId, sourceId, page, quote, object, noteId]);

/** Where a use stands in the document now. It may have moved since the list of uses was read. */
export function placeOfUse(doc: DocNode, use: Pick<NotebookUse, "at" | "note_id" | "page" | "quote" | "label">, paperId: string): number | null {
  const found: Array<{ at: number; pos: number; source: TrailSource }> = [];
  let at = 0;
  doc.descendants((node, pos) => {
    if (!NAMES.has(node.type.name)) return true;
    found.push({ at: at++, pos, source: sourceOf(node.attrs) });
    return false;
  });
  const same = found.filter(
    ({ source }) => source.paperId === paperId && source.page === use.page && (source.quote ?? "") === use.quote && (source.object ?? "") === use.label && source.noteId === use.note_id,
  );
  same.sort((a, b) => Math.abs(a.at - use.at) - Math.abs(b.at - use.at));
  return same[0]?.pos ?? null;
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Fewer letters than this could be anywhere on a page. */
const ENOUGH = 20;

/** The uses of a highlight or a margin note, also of the same words sent straight from the PDF. */
export function usesOfNote(uses: NotebookUse[], note: { id: string; page: number; quote?: string }): NotebookUse[] {
  const words = plain(note.quote ?? "");
  return uses.filter((use) => {
    if (use.note_id) return use.note_id === note.id;
    const used = plain(use.quote);
    return use.page === note.page && Math.min(words.length, used.length) >= ENOUGH && (words.includes(used) || used.includes(words));
  });
}

export interface UseAt {
  notebookId: string;
  paperId: string;
  use: NotebookUse;
}
/** A block of a notebook, counted from 0. */
export interface BlockAt {
  notebookId: string;
  block: number;
}

/** A heading of a notebook, as a link to it says. */
export interface HeadingAt {
  notebookId: string;
  link: Pick<NotebookLinkAttrs, "headingId" | "heading">;
}

/** A figure, table or equation of a notebook, by its anchor. */
export interface ItemAt {
  notebookId: string;
  item: string;
}

/** Where the heading is that a link leads to, by its anchor or else its words. */
export function placeOfHeading(doc: DocNode, link: HeadingAt["link"]): number | null {
  const headings: Array<{ anchor: string | null; text: string; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") headings.push({ anchor: node.attrs.anchor as string | null, text: wordsIn(node.toJSON() as JSONContent), pos });
    return !node.isTextblock;
  });
  return headingOf(link, headings)?.pos ?? null;
}

/** Where a block starts. The notebook may have become shorter since it was found. */
export function placeOfBlock(doc: DocNode, block: number): number | null {
  let at: number | null = null;
  doc.forEach((_, pos, index) => {
    if (index === block) at = pos;
  });
  return at;
}

// A place that was clicked goes to the notebook that is open, or waits for the one being opened.
type Wanted = UseAt | BlockAt | HeadingAt | ItemAt;
type Receiver = (wanted: Wanted) => void;
const receivers = new Map<string, Receiver>();
let waiting: Wanted | null = null;

export function goToUse(wanted: Wanted): void {
  const receive = receivers.get(wanted.notebookId);
  if (receive) receive(wanted);
  else waiting = wanted;
}

export function receiveUses(notebookId: string, receive: Receiver): () => void {
  receivers.set(notebookId, receive);
  if (waiting?.notebookId === notebookId) {
    const wanted = waiting;
    waiting = null;
    receive(wanted);
  }
  return () => {
    if (receivers.get(notebookId) === receive) receivers.delete(notebookId);
  };
}
