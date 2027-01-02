/**
 * What a notebook can hold. Besides ordinary writing, and pictures of the writer's own (`image`),
 * there are three nodes that come from a paper:
 * a `passage` (its exact words), a `figure` (drawn from the PDF) and a `citation`. Each keeps where
 * it came from, so that a click leads back to the very sentence. The server reads `paperId`,
 * `quote` and `imageId` (backend/app/services/notebooks.py). A `notebookLink` leads to another
 * notebook, or to a heading (lib/notebook-links.ts). A `footnote` holds its words, and an `ownRef`
 * refers to a figure, table or equation of the notebook (lib/notebook-numbers.ts). A table with
 * `evidence` has papers down its side and questions along its top (lib/notebook-evidence.ts). An
 * `argument` is a claim with the notes on it, in an `argumentGroup` for each side (lib/notebook-argument.ts).
 * A `statement` is a theorem, a definition or the like (lib/notebook-statements.ts). Suggested edits
 * are marks (lib/notebook-suggest.ts).
 */
import { Extension, mergeAttributes, Node, type Editor, type Extensions, type JSONContent } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { Table, TableCell, TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { InputRule } from "@tiptap/core";
import type { Node as DocNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin } from "@tiptap/pm/state";

import type { HighlightColor } from "./api";
import type { Box } from "./geometry";
import { ArgumentGroup, ArgumentNode, NotebookDocument } from "./notebook-argument";
import { Evidence } from "./notebook-evidence";
import { Checklist, ChecklistItem, Contents, Ink, Layout, Marker, PageBreak, type Stand } from "./notebook-format";
import { Numbering, type OwnRefAttrs } from "./notebook-numbers";
import { StatementNode } from "./notebook-statements";
import { isDeleted, SuggestAdd, SuggestDelete, Suggesting } from "./notebook-suggest";
import { Typing } from "./notebook-typing";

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
  stand?: Stand | null;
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
  stand?: Stand | null;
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
    keptAll({ paperId: "", page: 1, label: "", caption: "", cut: null, width: null, height: null, work: null, size: null, stand: null }),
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
  addAttributes: () => keptAll({ imageId: "", alt: "", caption: "", width: null, height: null, size: null, stand: null }),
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

/** Selected with the arrow keys, something in a line opens with Enter. */
const onEnter = (type: string, open: (node: DocNode, at: number) => void) => ({
  Enter: ({ editor }: { editor: Editor }) => {
    const { selection } = editor.state;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== type) return false;
    open(selection.node, selection.from);
    return true;
  },
});

/** A note at the foot of the page. Its number is drawn by the stylesheet. */
export const Footnote = Node.create<{ onOpen: (at: number) => void }>({
  name: "footnote",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addOptions: () => ({ onOpen: () => undefined }),
  addAttributes: () => keptAll({ text: "" }),
  parseHTML: () => [{ tag: "span[data-footnote]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes({ "data-footnote": "" }, HTMLAttributes), footnoteWords(node.attrs.text as string)],
  renderText: ({ node }) => footnoteWords(node.attrs.text as string),
  addNodeView() {
    return ({ node, getPos }) => {
      const dom = document.createElement("sup");
      dom.className = "nbFootnote";
      const show = (text: string) => {
        dom.title = text;
        dom.setAttribute("aria-label", `Footnote: ${text}`);
      };
      show(node.attrs.text as string);
      dom.addEventListener("click", () => {
        const at = getPos();
        if (at !== undefined) this.options.onOpen(at);
      });
      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false;
          show(next.attrs.text as string);
          return true;
        },
        ignoreMutation: () => true,
      };
    };
  },
  addKeyboardShortcuts() {
    return onEnter(this.name, (_node, at) => this.options.onOpen(at));
  },
});
const footnoteWords = (text: string) => ` (${text}) `;

/** "Figure 2", for a figure, table or equation of this notebook. */
export const OwnRef = Node.create<{ onOpen: (to: string) => void }>({
  name: "ownRef",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addOptions: () => ({ onOpen: () => undefined }),
  addAttributes: () => keptAll({ to: "", kind: "Figure", label: "" }),
  parseHTML: () => [{ tag: "span[data-own-ref]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes({ "data-own-ref": "", class: "nbOwnRef" }, HTMLAttributes), (node.attrs as OwnRefAttrs).label],
  renderText: ({ node }) => (node.attrs as OwnRefAttrs).label,
  addProseMirrorPlugins() {
    const { onOpen } = this.options;
    return [
      new Plugin({
        props: {
          handleClickOn: (_view, _pos, node, _at, event) => {
            if (node.type !== this.type || event.shiftKey || event.metaKey || event.ctrlKey) return false;
            onOpen(node.attrs.to as string);
            return true;
          },
        },
      }),
    ];
  },
  addKeyboardShortcuts() {
    return onEnter(this.name, ({ attrs }) => this.options.onOpen(attrs.to as string));
  },
});

/** The words of what stands in a line but is not text, as the server reads them (`plain_text`). */
export function wordsInLine({ type, attrs }: JSONContent): string | null {
  if (type === "notebookLink") return linkWords(attrs as NotebookLinkAttrs);
  if (type === "ownRef") return String(attrs?.label ?? "");
  return type === "footnote" ? footnoteWords(String(attrs?.text ?? "")) : null;
}

/** What links and references know something by. A copy gets none (lib/notebook-numbers.ts). */
const Anchors = Extension.create({
  name: "anchors",
  addGlobalAttributes: () => [{ types: ["heading", "figure", "image", "table", "blockMath", "statement"], attributes: { anchor: kept("anchor") } }],
});

/** A table that can have a caption: null for none, "" for one that is still to be written. */
export const CaptionedTable = Table.extend({
  addAttributes() {
    return { ...this.parent?.(), caption: kept("caption"), evidence: kept("evidence") };
  },
  // A caption from elsewhere would otherwise become a cell.
  parseHTML: () => [{ tag: "table" }, { tag: "caption", ignore: true }],
});

/** A cell of an evidence table says in `state` why it has no answer. */
const AnswerCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), state: kept("state") };
  },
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

/** Code has no other looks, but it can be suggested too. */
const SuggestableCode = Code.extend({ excludes: "bold italic underline strike superscript subscript link ink marker" });

export interface SchemaParts {
  citation?: typeof Citation;
  passage?: typeof PassageNode;
  figure?: typeof FigureNode;
  image?: typeof ImageNode;
  table?: typeof CaptionedTable;
  link?: typeof NotebookLink;
  argument?: typeof ArgumentNode;
  onMath?: (latex: string, at: number, block: boolean) => void;
  /** A footnote, or a reference to something in this notebook, was clicked. */
  onFootnote?: (at: number) => void;
  onOwnRef?: (anchor: string) => void;
  /** The cell of an evidence table at this place was clicked, or asked about with a key. */
  onAnswer?: (pos: number, byKey: boolean) => void;
  /** Whether figures, tables and equations show their numbers at first. */
  numbered?: boolean;
}

/** The editor's extensions. The app gives the paper nodes that draw themselves. */
export function notebookSchema({ citation = Citation, passage = PassageNode, figure = FigureNode, image = ImageNode, table = CaptionedTable, link = NotebookLink, argument = ArgumentNode, onMath, onFootnote, onOwnRef, onAnswer, numbered = false }: SchemaParts = {}): Extensions {
  const katexOptions = { throwOnError: false };
  return [
    NotebookDocument,
    StarterKit.configure({
      document: false,
      code: false,
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, defaultProtocol: "https" },
      codeBlock: { enableTabIndentation: true, tabSize: 2 },
      dropcursor: { width: 2, color: "var(--accent)" },
    }),
    SuggestableCode,
    Superscript,
    Subscript,
    TableKit.configure({ table: false, tableCell: false }),
    AnswerCell,
    table.configure({ resizable: true, handleWidth: 6, cellMinWidth: 48, lastColumnResizable: false }),
    MathInline.configure({ katexOptions, onClick: (node, at) => onMath?.(node.attrs.latex as string, at, false) }),
    BlockMath.configure({ katexOptions, onClick: (node, at) => onMath?.(node.attrs.latex as string, at, true) }),
    citation,
    passage,
    figure,
    image,
    link,
    argument,
    ArgumentGroup,
    Footnote.configure({ onOpen: (at) => onFootnote?.(at) }),
    OwnRef.configure({ onOpen: (anchor) => onOwnRef?.(anchor) }),
    Anchors,
    Layout,
    Ink,
    Marker,
    Checklist,
    ChecklistItem,
    PageBreak,
    Contents,
    StatementNode,
    SuggestAdd,
    SuggestDelete,
    Suggesting,
    Typing,
    Numbering.configure({ numbered }),
    Evidence.configure({ onAnswer: (pos, byKey) => onAnswer?.(pos, byKey) }),
  ];
}

/** Every node of a document, in the order it is read, without those that are suggested to go. */
export function* eachNode(node: JSONContent): Generator<JSONContent> {
  if (isDeleted(node)) return;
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
    else if (node.type !== "citation" && node.type !== "inlineMath") text += wordsInLine(node) ?? " ";
  }
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}
