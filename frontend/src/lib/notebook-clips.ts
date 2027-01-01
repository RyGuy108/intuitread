/**
 * What goes from a paper or a note into a notebook: a passage, a note, a figure or a citation. It is
 * carried by a drag, by copy and paste, or by a button, and always knows its paper and page.
 */
import type { JSONContent } from "@tiptap/core";

import type { ReaderNote } from "./api";
import type { CitationAttrs, FigureAttrs, ImageAttrs, PassageAttrs, Work } from "./notebook-schema";
import { resolveWikiTarget, wikiPage } from "./wikilinks";

export type Clip =
  | ({ type: "passage"; /** What the reader wrote about it, as Markdown. */ note?: string } & PassageAttrs)
  | { type: "margin"; paperId: string; page: number; text: string; noteId: string; work: Work | null }
  | ({ type: "figure" } & FigureAttrs)
  /** A picture of the writer's own. */
  | ({ type: "image" } & ImageAttrs)
  | ({ type: "citation" } & Partial<CitationAttrs>)
  /** Part of another notebook, as the editor has it, with its citations. */
  | { type: "writing"; text: string; content: JSONContent[] };

/** How a clip travels in a drag or on the clipboard. Text beside it is for other apps. */
export const CLIP_TYPE = "application/x-intuitread-clip";

export function readClip(data: DataTransfer | null): Clip | null {
  const raw = data?.getData(CLIP_TYPE);
  if (!raw) return null;
  try {
    const clip = JSON.parse(raw) as Clip;
    if (clip.type === "writing") return Array.isArray(clip.content) ? clip : null;
    return ["passage", "margin", "figure", "image", "citation"].includes(clip.type) ? clip : null;
  } catch {
    return null;
  }
}

export function writeClip(data: DataTransfer, clip: Clip, text: string): void {
  data.setData(CLIP_TYPE, JSON.stringify(clip));
  data.setData("text/plain", text);
}

type AnyWork = Work & Record<string, unknown>;
/** What is kept of a paper or a source beside its citations. */
export function workOf(work: AnyWork | Work | undefined | null): Work | null {
  if (!work) return null;
  const { title, authors, year, venue, doi, arxiv_id, source_url } = work;
  return { title, authors, year, venue, doi, arxiv_id, source_url };
}

export function noteClip(note: ReaderNote, work: Work | null): Clip {
  const { id: noteId, paper_id: paperId, page_number: page } = note;
  if (note.kind === "margin") return { type: "margin", paperId, page, text: note.text, noteId, work };
  return { type: "passage", paperId, page, pageEnd: null, quote: note.quote, color: note.color, noteId, noteKind: "highlight", work, note: note.text };
}

export const citationNode = (attrs: Partial<CitationAttrs>): JSONContent => ({
  type: "citation",
  attrs: {
    paperId: null,
    sourceId: null,
    page: null,
    pageEnd: null,
    quote: null,
    object: null,
    noteId: null,
    noteKind: null,
    narrative: false,
    showPage: true,
    work: null,
    ...attrs,
  },
});

type Papers = ReadonlyArray<{ id: string; title: string }>;

const INLINE = /\$\$?([^$\n]+?)\$\$?|\*\*([^*\n]+)\*\*|(?<![*\w])\*([^*\n]+)\*(?!\w)|`([^`\n]+)`|\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

function inline(text: string, papers: Papers): JSONContent[] {
  const nodes: JSONContent[] = [];
  const add = (words: string, mark?: string) => words && nodes.push({ type: "text", text: words, ...(mark ? { marks: [{ type: mark }] } : {}) });
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, math, bold, italic, code, target, label] = match;
    add(text.slice(last, match.index));
    last = match.index + whole.length;
    if (math) nodes.push({ type: "inlineMath", attrs: { latex: math.trim() } });
    else if (bold) add(bold, "bold");
    else if (italic) add(italic, "italic");
    else if (code) add(code, "code");
    else {
      const paperId = resolveWikiTarget(target, papers);
      if (paperId) nodes.push(citationNode({ paperId, page: wikiPage(target) }));
      else add(label ?? target);
    }
  }
  add(text.slice(last));
  return nodes;
}

/** A note written in Markdown, as writing: paragraphs, lists, equations and links to papers. */
export function noteToNodes(markdown: string, papers: Papers = []): JSONContent[] {
  const blocks: JSONContent[] = [];
  for (const part of markdown.trim().split(/\n\s*\n/)) {
    const math = /^\s*\$\$\s*([\s\S]+?)\s*\$\$\s*$/.exec(part);
    if (math) {
      blocks.push({ type: "blockMath", attrs: { latex: math[1] } });
      continue;
    }
    let words: string[] = [];
    let list = null as JSONContent | null;
    const flush = () => {
      if (words.length) blocks.push({ type: "paragraph", content: inline(words.join(" "), papers) });
      words = [];
    };
    for (const line of part.split("\n")) {
      const item = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        flush();
        const type = item[1] ? "bulletList" : "orderedList";
        if (list?.type !== type) blocks.push((list = { type, content: [] }));
        list.content!.push({ type: "listItem", content: [{ type: "paragraph", content: inline(item[2], papers) }] });
      } else if (line.trim()) {
        list = null;
        words.push(line.trim().replace(/^(?:#{1,6}|>)\s+/, ""));
      }
    }
    flush();
  }
  return blocks;
}

/** What a clip becomes in the notebook. Nothing in it is lost: the reader's own words stay text
 * they can edit, and the paper's words keep their place in the paper. */
export function clipNodes(clip: Clip, papers: Papers = []): JSONContent[] {
  switch (clip.type) {
    case "passage": {
      const { type, note, ...attrs } = clip;
      return [{ type, attrs }, ...noteToNodes(note ?? "", papers)];
    }
    case "figure":
    case "image": {
      const { type, ...attrs } = clip;
      return [{ type, attrs }];
    }
    case "margin": {
      const { paperId, page, noteId, work } = clip;
      const nodes = noteToNodes(clip.text, papers);
      const citation = citationNode({ paperId, page, noteId, noteKind: "margin", work });
      const last = nodes.at(-1);
      if (last?.type === "paragraph") last.content = withCitation(last.content ?? [], citation);
      else nodes.push({ type: "paragraph", content: [citation] });
      return nodes;
    }
    case "writing":
      return clip.content;
    case "citation": {
      const { type, ...attrs } = clip;
      return [{ ...citationNode(attrs), type }];
    }
  }
}

/** A citation goes before the full stop of the sentence it is for. */
function withCitation(content: JSONContent[], citation: JSONContent): JSONContent[] {
  const last = content.at(-1);
  if (last?.type !== "text" || last.marks?.length) return [...content, { type: "text", text: " " }, citation];
  const [, words, stop] = /^([\s\S]*?)([.!?]*)\s*$/.exec(last.text ?? "")!;
  return [
    ...content.slice(0, -1),
    { type: "text", text: `${words} ` },
    citation,
    ...(stop ? [{ type: "text", text: stop }] : []),
  ];
}

/** A clip as text, for a drop or a paste into another app. */
export function clipText(clip: Clip, citation: string): string {
  if (clip.type === "passage") return `“${clip.quote}” ${citation}${clip.note ? `\n\n${clip.note}` : ""}`;
  if (clip.type === "margin" || clip.type === "writing") return `${clip.text} ${citation}`.trimEnd();
  if (clip.type === "figure") return [clip.label, citation].filter(Boolean).join(" ");
  return citation;
}

// Clips sent with a button go to the notebook that is open, or wait for the one being opened.
type Receiver = (clip: Clip) => void;
let receiver: Receiver | null = null;
let waiting: Clip[] = [];

export function sendClip(clip: Clip): void {
  if (receiver) receiver(clip);
  else waiting.push(clip);
}

export function receiveClips(receive: Receiver): () => void {
  receiver = receive;
  const clips = waiting;
  waiting = [];
  clips.forEach((clip) => receive(clip));
  return () => {
    if (receiver === receive) receiver = null;
  };
}

export const clipsWaiting = () => waiting.length > 0;
