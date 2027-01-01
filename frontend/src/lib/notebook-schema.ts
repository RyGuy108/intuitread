/**
 * What a notebook can hold. Besides ordinary writing, and pictures of the writer's own (`image`),
 * there are three nodes that come from a paper:
 * a `passage` (its exact words), a `figure` (drawn from the PDF) and a `citation`. Each keeps where
 * it came from, so that a click leads back to the very sentence. The server reads `paperId`,
 * `quote` and `imageId` (backend/app/services/notebooks.py). A `notebookLink` leads to another
 * notebook, or to a heading (lib/notebook-links.ts).
 */
import { Extension, mergeAttributes, Node, type Extensions, type JSONContent } from "@tiptap/core";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { Table, TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { InputRule } from "@tiptap/core";

import type { HighlightColor } from "./api";
import type { Box } from "./geometry";

/** Enough of a work to cite it, kept with the citation in case the paper leaves the library. */
export interface Work {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  source_url: string | null;
}

type NoteSource = "highlight" | "margin";

export interface CitationAttrs {
  paperId: string | null;
  sourceId: string | null;
  /** The page of the PDF, counted from 1. */
  page: number | null;
  pageEnd: number | null;
  /** The sentence it leads to. */
  quote: string | null;
  /** "Figure 3", when that is what is cited. */
  object: string | null;
  /** The highlight or margin note it came with, to look its uses up by. */
  noteId: string | null;
  noteKind: NoteSource | null;
  /** "Vaswani et al. (2017)" in a sentence, instead of "(Vaswani et al., 2017)" after one. */
  narrative: boolean;
  /** Whether the citation names the page. */
  showPage: boolean;
  work: Work | null;
}

export interface PassageAttrs {
  paperId: string;
  page: number;
  pageEnd: number | null;
  quote: string;
  color: HighlightColor | null;
  noteId: string | null;
  noteKind: NoteSource | null;
  work: Work | null;
}

/** How a figure, table, equation or snip is cut out of its page. */
export interface Cut {
  box: Box;
  /** Leave out what belongs to the lines above and below: for equations. */
  alone?: boolean;
  omit?: Box;
}

export interface FigureAttrs {
  paperId: string;
  page: number;
  /** "Figure 3", or "" for a snip. */
  label: string;
  caption: string;
  cut: Cut | null;
  /** Its size on the page, in PDF units, so that the writing doesn't jump when it is drawn. */
  width: number | null;
  height: number | null;
  work: Work | null;
  /** How much of the width of the writing it takes, in percent; null for its own size. */
  size?: number | null;
}

/** A picture of the writer's own. The file is at /notebook-images/{imageId}. */
export interface ImageAttrs {
  imageId: string;
  alt: string;
  caption: string;
  /** Its own size, in pixels. */
  width: number | null;
  height: number | null;
  /** How much of the width of the writing it takes, in percent; null for its own size. */
  size: number | null;
}

export interface NotebookLinkAttrs {
  notebookId: string;
  /** The anchor of the heading it leads to, if it leads to one. */
  headingId: string | null;
  /** What the two were called when the link was made. */
  title: string;
  heading: string | null;
}

/** An attribute kept in the HTML that is copied, so that it survives being pasted. */
const kept = (name: string, fallback: unknown = null) => ({
  default: fallback,
  parseHTML: (element: HTMLElement) => {
    const value = element.getAttribute(`data-${name.toLowerCase()}`);
    if (value === null) return fallback;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return fallback;
    }
  },
  renderHTML: (attributes: Record<string, unknown>) =>
    attributes[name] === fallback ? {} : { [`data-${name.toLowerCase()}`]: JSON.stringify(attributes[name]) },
});

const keptAll = (names: Record<string, unknown>) => Object.fromEntries(Object.entries(names).map(([name, fallback]) => [name, kept(name, fallback)]));

export const Citation = Node.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addAttributes: () =>
    keptAll({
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
    }),
  parseHTML: () => [{ tag: "span[data-citation]" }],
  // Its words are what other apps get from a copy. Pasted back here, only the attributes are read.
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes({ "data-citation": "" }, HTMLAttributes), copiedCitation(node.attrs as CitationAttrs)],
  renderText: ({ node }) => copiedCitation(node.attrs as CitationAttrs),
});

export const PassageNode = Node.create({
  name: "passage",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () =>
    keptAll({ paperId: "", page: 1, pageEnd: null, quote: "", color: null, noteId: null, noteKind: null, work: null }),
  parseHTML: () => [{ tag: "blockquote[data-passage]", priority: 60 }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "blockquote",
    mergeAttributes({ "data-passage": "" }, HTMLAttributes),
    `“${(node.attrs as PassageAttrs).quote}” ${copiedCitation(node.attrs as PassageAttrs)}`,
  ],
  renderText: ({ node }) => `“${(node.attrs as PassageAttrs).quote}” ${copiedCitation(node.attrs as PassageAttrs)}`,
});

export const FigureNode = Node.create({
  name: "figure",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () =>
    keptAll({ paperId: "", page: 1, label: "", caption: "", cut: null, width: null, height: null, work: null, size: null }),
  parseHTML: () => [{ tag: "figure[data-paper-figure]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "figure",
    mergeAttributes({ "data-paper-figure": "" }, HTMLAttributes),
    [(node.attrs as FigureAttrs).label, (node.attrs as FigureAttrs).caption].filter(Boolean).join(": "),
  ],
  renderText: ({ node }) => [(node.attrs as FigureAttrs).label, copiedCitation(node.attrs as FigureAttrs)].filter(Boolean).join(" "),
});

export const ImageNode = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => keptAll({ imageId: "", alt: "", caption: "", width: null, height: null, size: null }),
  parseHTML: () => [{ tag: "figure[data-own-picture]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["figure", mergeAttributes({ "data-own-picture": "" }, HTMLAttributes), (node.attrs as ImageAttrs).caption],
  renderText: ({ node }) => (node.attrs as ImageAttrs).caption,
});

/** "Methods › Sampling", as the server writes it (`link_words`). */
export const linkWords = ({ title, heading }: Pick<NotebookLinkAttrs, "title" | "heading">) => [title.trim() || "Untitled notebook", heading].filter(Boolean).join(" › ");

/** A link to another notebook, or to a heading. */
export const NotebookLink = Node.create({
  name: "notebookLink",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addAttributes: () => keptAll({ notebookId: "", headingId: null, title: "", heading: null }),
  parseHTML: () => [{ tag: "span[data-notebook-link]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes({ "data-notebook-link": "" }, HTMLAttributes), linkWords(node.attrs as NotebookLinkAttrs)],
  renderText: ({ node }) => linkWords(node.attrs as NotebookLinkAttrs),
});

/** What links know a heading by. Of two that have the same one, after a split or a copy, a link goes to the first. */
const HeadingAnchor = Extension.create({
  name: "headingAnchor",
  addGlobalAttributes: () => [{ types: ["heading"], attributes: { anchor: kept("anchor") } }],
});

/** A table that can have a caption: null for none, "" for one that is still to be written. */
export const CaptionedTable = Table.extend({
  addAttributes() {
    return { ...this.parent?.(), caption: kept("caption") };
  },
  // A caption from elsewhere would otherwise become a cell.
  parseHTML: () => [{ tag: "table" }, { tag: "caption", ignore: true }],
});

const surname = (name: string) => name.replace(/[{}]/g, "").split(",")[0].trim().split(" ").at(-1) ?? name;

/** A citation without a style, for the plain text of a copy. */
export function plainCitation({ work, page }: { work: Work | null; page: number | null }): string {
  if (!work) return "";
  const names = work.authors.length > 2 ? `${surname(work.authors[0])} et al.` : work.authors.map(surname).join(" and ") || work.title;
  return `(${[names, work.year, page && `p. ${page}`].filter(Boolean).join(", ")})`;
}

type Copyable = Pick<CitationAttrs, "paperId" | "page" | "work"> & Partial<CitationAttrs>;
let written: ((cited: Copyable) => string) | null = null;
/** An ordinary copy has the citations as the open notebook shows them, in the reader's style. */
export function citeCopiesAs(write: (cited: Copyable) => string): () => void {
  written = write;
  return () => {
    if (written === write) written = null;
  };
}
const copiedCitation = (cited: Copyable): string => written?.(cited) || plainCitation(cited);

/** Turns $…$ into an equation as it is typed. "$5 and $6" stays as it is. */
export const TYPED_MATH = /(?:^|[\s(])(\$([^\s$](?:[^$\n]*[^\s$\\])?)\$)$/;

const MathInline = InlineMath.extend({
  addInputRules() {
    return [
      new InputRule({
        find: TYPED_MATH,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from + match[0].length - match[1].length, range.to, this.type.create({ latex: match[2] }));
        },
      }),
    ];
  },
});

export interface SchemaParts {
  citation?: typeof Citation;
  passage?: typeof PassageNode;
  figure?: typeof FigureNode;
  image?: typeof ImageNode;
  table?: typeof CaptionedTable;
  link?: typeof NotebookLink;
  onMath?: (latex: string, at: number, block: boolean) => void;
}

/** The editor's extensions. The app gives the paper nodes that draw themselves. */
export function notebookSchema({ citation = Citation, passage = PassageNode, figure = FigureNode, image = ImageNode, table = CaptionedTable, link = NotebookLink, onMath }: SchemaParts = {}): Extensions {
  const katexOptions = { throwOnError: false };
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, defaultProtocol: "https" },
      codeBlock: { enableTabIndentation: true, tabSize: 2 },
      dropcursor: { width: 2, color: "var(--accent)" },
    }),
    Superscript,
    Subscript,
    TableKit.configure({ table: false }),
    table.configure({ resizable: false }),
    MathInline.configure({ katexOptions, onClick: (node, at) => onMath?.(node.attrs.latex as string, at, false) }),
    BlockMath.configure({ katexOptions, onClick: (node, at) => onMath?.(node.attrs.latex as string, at, true) }),
    citation,
    passage,
    figure,
    image,
    link,
    HeadingAnchor,
  ];
}

/** Every node of a document, in the order it is read. */
export function* eachNode(node: JSONContent): Generator<JSONContent> {
  yield node;
  for (const child of node.content ?? []) yield* eachNode(child);
}

/** The highlights and margin notes that are used in a document. */
export function usedNotes(doc: JSONContent): Set<string> {
  const used = new Set<string>();
  for (const { attrs } of eachNode(doc)) if (typeof attrs?.noteId === "string") used.add(attrs.noteId);
  return used;
}

/** How many words there are, quoted ones included. */
export function countWords(doc: JSONContent): number {
  let text = "";
  for (const node of eachNode(doc)) {
    if (node.type === "text") text += node.text ?? "";
    else if (node.type === "passage") text += ` ${String(node.attrs?.quote ?? "")} `;
    else if (node.type === "notebookLink") text += linkWords(node.attrs as NotebookLinkAttrs);
    else if (node.type !== "citation" && node.type !== "inlineMath") text += " ";
  }
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}
