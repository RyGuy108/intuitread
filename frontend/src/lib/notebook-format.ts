/**
 * How the writing is laid out: where a line stands, colors, page breaks, a table of contents, where
 * a picture stands, and the pages it is printed on. All of it is in the document, so that it goes
 * along to Word, LaTeX and PDF.
 */
import { Extension, Mark, mergeAttributes, Node, type Editor, type JSONContent } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { abbreviationsIn, listOf, LISTS, type ListOf } from "./notebook-lists";
import { isNumbered, itemsIn } from "./notebook-numbers";
import { outlineOf } from "./notebook-outline";

// Pages ---------------------------------------------------------------------

export const FONTS = {
  app: { label: "IntuitRead’s", css: "var(--font)", word: "Calibri" },
  serif: { label: "Serif", css: "var(--serif)", word: "Georgia" },
  times: { label: "Times New Roman", css: '"Times New Roman", Times, serif', word: "Times New Roman" },
  arial: { label: "Arial", css: "Arial, Helvetica, sans-serif", word: "Arial" },
} as const;
export const SPACINGS = [
  { value: 0, label: "As in the app" },
  { value: 1, label: "Single" },
  { value: 1.15, label: "1.15" },
  { value: 1.5, label: "1.5" },
  { value: 2, label: "Double" },
] as const;
/** In millimetres. */
export const MARGINS = { narrow: 12.7, normal: 25.4, wide: 38.1 } as const;
export const PAPERS = { a4: { label: "A4", width: 210, height: 297 }, letter: { label: "US Letter", width: 215.9, height: 279.4 } } as const;

export interface PageSetup {
  font: keyof typeof FONTS;
  spacing: (typeof SPACINGS)[number]["value"];
  paper: keyof typeof PAPERS;
  margins: keyof typeof MARGINS;
  /** Headings are numbered: 1, 1.1. */
  sections: boolean;
  pageNumbers: boolean;
  /** Who wrote it, under the title of a file. */
  authors: string;
  /** Files have no authors, for a review in which they are not to be known. */
  blind: boolean;
  columns: 1 | 2;
  /** Beside each line of a Word or LaTeX file. */
  lineNumbers: boolean;
  /** At the top of each page. */
  header: string;
  /** How many words the whole may have; 0 for as many as it takes. */
  words: number;
}
export const PLAIN_PAGE: PageSetup = { font: "app", spacing: 0, paper: "a4", margins: "normal", sections: false, pageNumbers: false, authors: "", blind: false, columns: 1, lineNumbers: false, header: "", words: 0 };

/** A number of words, or 0 for none. */
export const limitOf = (held: unknown): number => (typeof held === "number" && Number.isFinite(held) ? Math.min(1_000_000, Math.max(0, Math.round(held))) : 0);
/** The authors as a file names them. */
export const namedAuthors = ({ authors, blind }: PageSetup): string => (blind ? "" : authors.trim());

/** The pages that a document asks for. What is not known counts as not asked. */
export function pageOf(held: unknown): PageSetup {
  const page = (held && typeof held === "object" ? held : {}) as Record<string, unknown>;
  const oneOf = <T extends keyof PageSetup>(name: T, known: object): PageSetup[T] => (typeof page[name] === "string" && Object.hasOwn(known, page[name]) ? (page[name] as PageSetup[T]) : PLAIN_PAGE[name]);
  return {
    font: oneOf("font", FONTS),
    paper: oneOf("paper", PAPERS),
    margins: oneOf("margins", MARGINS),
    spacing: SPACINGS.find(({ value }) => value === page.spacing)?.value ?? 0,
    sections: page.sections === true,
    pageNumbers: page.pageNumbers === true,
    authors: typeof page.authors === "string" ? page.authors.slice(0, 1000) : "",
    blind: page.blind === true,
    columns: page.columns === 2 ? 2 : 1,
    lineNumbers: page.lineNumbers === true,
    header: typeof page.header === "string" ? page.header.slice(0, 200) : "",
    words: limitOf(page.words),
  };
}

// Sections --------------------------------------------------------------------

/** Parts of a paper that have no number in any style. */
const UNNUMBERED = /^(?:abstract|summary|keywords?|acknowledge?ments?|references|bibliography|declarations?|author contributions|funding|competing interests|conflicts? of interest|data availability(?: statement)?)[:.]?$/i;
export const takesNumber = (heading: string) => !!heading.trim() && !UNNUMBERED.test(heading.trim());

/** "1", "1.1" for each heading, or null for one without. The highest level that is used counts as the first. */
export function sectionNumbers(headings: ReadonlyArray<{ level: number; text: string }>): Array<string | null> {
  const top = Math.min(...headings.map(({ level }) => level));
  const counts: number[] = [];
  return headings.map(({ level, text }) => {
    if (!takesNumber(text)) return null;
    const depth = level - top;
    counts.length = Math.min(counts.length, depth + 1);
    for (let each = 0; each <= depth; each += 1) counts[each] ??= each < depth ? 1 : 0;
    counts[depth] += 1;
    return counts.join(".");
  });
}

const wordsOf = (node: JSONContent): string => (node.type === "text" ? (node.text ?? "") : (node.content ?? []).map(wordsOf).join(""));
/** The same for a document that is exported. Empty where its headings have none. */
export function numbersOfSections(doc: JSONContent): Map<JSONContent, string> {
  if (!pageOf(doc.attrs?.page).sections) return new Map();
  const headings: JSONContent[] = [];
  const walk = (node: JSONContent) => (node.type === "heading" ? void headings.push(node) : node.content?.forEach(walk));
  walk(doc);
  const numbers = sectionNumbers(headings.map((node) => ({ level: Number(node.attrs?.level ?? 1), text: wordsOf(node) })));
  return new Map(headings.flatMap((node, index) => (numbers[index] ? [[node, numbers[index]]] : [])));
}

export interface ContentsEntry {
  number: string | null;
  text: string;
  depth: number;
}
/** What a table of contents lists, for an export. */
export function contentsOf(doc: JSONContent): ContentsEntry[] {
  const numbers = numbersOfSections(doc);
  const headings: Array<{ node: JSONContent; level: number; text: string }> = [];
  const walk = (node: JSONContent) => (node.type === "heading" ? void headings.push({ node, level: Number(node.attrs?.level ?? 1), text: wordsOf(node).trim() }) : node.content?.forEach(walk));
  walk(doc);
  const top = Math.min(...headings.map(({ level }) => level));
  return headings.filter(({ text }) => text).map(({ node, level, text }) => ({ number: numbers.get(node) ?? null, text, depth: level - top }));
}

// Lines -----------------------------------------------------------------------

export type Align = "center" | "right" | "justify";
export const MOST_INDENT = 8;
const LINES = ["paragraph", "heading"];
export const alignOf = (held: unknown): Align | null => (held === "center" || held === "right" || held === "justify" ? held : null);
export const indentOf = (held: unknown): number => (typeof held === "number" ? Math.min(MOST_INDENT, Math.max(0, Math.round(held))) : 0);

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    layout: {
      /** Null for the left, which is where lines stand by themselves. */
      setAlign: (align: Align | null) => ReturnType;
      indentBy: (steps: number) => ReturnType;
      setInk: (name: string | null) => ReturnType;
      setMarker: (name: string | null) => ReturnType;
      /** Takes off every mark and how the lines stand. */
      clearFormat: () => ReturnType;
      insertPageBreak: () => ReturnType;
      setPage: (page: Partial<PageSetup>) => ReturnType;
    };
  }
}

const sectionsKey = new PluginKey<DecorationSet>("sections");
function numberedSections(doc: DocNode): DecorationSet {
  if (!pageOf(doc.attrs.page).sections) return DecorationSet.empty;
  const headings: Array<{ pos: number; node: DocNode }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") headings.push({ pos, node });
    return !node.isTextblock;
  });
  const numbers = sectionNumbers(headings.map(({ node }) => ({ level: Number(node.attrs.level), text: node.textContent })));
  return DecorationSet.create(
    doc,
    headings.flatMap(({ pos, node }, index) => (numbers[index] ? [Decoration.node(pos, pos + node.nodeSize, { class: "nbSection", style: `--section: "${numbers[index]}"` })] : [])),
  );
}

export const Layout = Extension.create({
  name: "layout",
  addGlobalAttributes: () => [
    {
      types: LINES,
      attributes: {
        align: {
          default: null,
          // Left and justified lines are what other programs say of every paragraph.
          parseHTML: (element: HTMLElement) => alignOf(element.dataset.align) ?? (/^(?:center|right)$/.test(element.style.textAlign) ? element.style.textAlign : null),
          renderHTML: ({ align }: Record<string, unknown>) => (alignOf(align) ? { "data-align": align, style: `text-align: ${alignOf(align)}` } : {}),
        },
        indent: {
          default: 0,
          parseHTML: (element: HTMLElement) => indentOf(Number(element.dataset.indent ?? 0)),
          renderHTML: ({ indent }: Record<string, unknown>) => (indentOf(indent) ? { "data-indent": indentOf(indent) } : {}),
        },
      },
    },
    // How many words a section may have.
    { types: ["heading"], attributes: { limit: { default: 0, parseHTML: (element: HTMLElement) => limitOf(Number(element.dataset.limit ?? 0)), renderHTML: ({ limit }: Record<string, unknown>) => (limitOf(limit) ? { "data-limit": limitOf(limit) } : {}) } } },
  ],
  addCommands() {
    const onLines =
      (change: (attrs: Record<string, unknown>) => Record<string, unknown>) =>
      ({ tr, state, dispatch }: { tr: import("@tiptap/pm/state").Transaction; state: import("@tiptap/pm/state").EditorState; dispatch: unknown }) => {
        let found = false;
        for (const { $from, $to } of tr.selection.ranges)
          state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
            if (!LINES.includes(node.type.name)) return;
            found = true;
            if (dispatch) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...change(node.attrs) });
          });
        return found;
      };
    return {
      setAlign: (align) => onLines(() => ({ align })),
      indentBy: (steps) => onLines(({ indent }) => ({ indent: indentOf(indentOf(indent) + steps) })),
      setInk:
        (name) =>
        ({ commands }) =>
          name ? commands.setMark("ink", { name }) : commands.unsetMark("ink"),
      setMarker:
        (name) =>
        ({ commands }) =>
          name ? commands.setMark("marker", { name }) : commands.unsetMark("marker"),
      clearFormat:
        () =>
        ({ chain }) =>
          chain()
            .command(({ tr, state }) => {
              const { from, to } = tr.selection;
              // A link is not a matter of looks.
              for (const mark of Object.values(state.schema.marks)) if (mark.name !== "link") tr.removeMark(from, to, mark);
              tr.setStoredMarks([]);
              return true;
            })
            .command((props) => onLines(() => ({ align: null, indent: 0 }))(props) || true)
            .run(),
      insertPageBreak:
        () =>
        ({ chain }) =>
          chain().insertContent([{ type: "pageBreak" }, { type: "paragraph" }]).run(),
      setPage:
        (page) =>
        ({ tr, dispatch }) => {
          dispatch?.(tr.setDocAttribute("page", { ...pageOf(tr.doc.attrs.page), ...page }));
          return true;
        },
    };
  },
  addKeyboardShortcuts() {
    // Read anew for each key: they work on the writing as it was when they were read.
    const { editor } = this;
    return {
      "Mod-Shift-l": () => editor.commands.setAlign(null),
      "Mod-Shift-e": () => editor.commands.setAlign("center"),
      "Mod-Shift-r": () => editor.commands.setAlign("right"),
      "Mod-Shift-j": () => editor.commands.setAlign("justify"),
      "Mod-]": () => editor.commands.indentBy(1),
      "Mod-[": () => editor.commands.indentBy(-1),
      "Mod-\\": () => editor.commands.clearFormat(),
      "Mod-Enter": () => editor.commands.insertPageBreak(),
    };
  },
  addProseMirrorPlugins: () => [
    new Plugin({
      key: sectionsKey,
      state: {
        init: (_, { doc }) => numberedSections(doc),
        apply: (tr, now) => (tr.docChanged ? numberedSections(tr.doc) : now),
      },
      props: { decorations: (state) => sectionsKey.getState(state) },
    }),
  ],
});

// Colors ----------------------------------------------------------------------

/** By name, so that they stay readable on a dark screen. What a file gets is the color on paper. */
export const INKS: Record<string, { label: string; paper: string }> = {
  gray: { label: "Gray", paper: "6B7280" },
  red: { label: "Red", paper: "B42318" },
  orange: { label: "Orange", paper: "B54708" },
  green: { label: "Green", paper: "067647" },
  blue: { label: "Blue", paper: "175CD3" },
  purple: { label: "Purple", paper: "6941C6" },
};
export const MARKERS: Record<string, { label: string; paper: string }> = {
  yellow: { label: "Yellow", paper: "FFF1A8" },
  green: { label: "Green", paper: "C9F0D0" },
  blue: { label: "Blue", paper: "CFE4FF" },
  pink: { label: "Pink", paper: "FFD6E5" },
};
const named = (known: object, data: string) => ({
  name: {
    default: null,
    parseHTML: (element: HTMLElement) => (Object.hasOwn(known, element.dataset[data] ?? "") ? element.dataset[data] : null),
    renderHTML: ({ name }: Record<string, unknown>) => ({ [`data-${data}`]: name }),
  },
});
export const Ink = Mark.create({
  name: "ink",
  addAttributes: () => named(INKS, "ink"),
  parseHTML: () => [{ tag: "span[data-ink]" }],
  renderHTML: ({ HTMLAttributes, mark }) => ["span", mergeAttributes(HTMLAttributes, { style: `color: var(--ink-${Object.hasOwn(INKS, mark.attrs.name) ? mark.attrs.name : "none"}, currentColor)` }), 0],
});
export const Marker = Mark.create({
  name: "marker",
  addAttributes: () => named(MARKERS, "marker"),
  parseHTML: () => [{ tag: "mark[data-marker]" }],
  renderHTML: ({ HTMLAttributes }) => ["mark", HTMLAttributes, 0],
});

// Blocks ----------------------------------------------------------------------

export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  selectable: true,
  parseHTML: () => [{ tag: "div[data-page-break]" }],
  renderHTML: () => ["div", { "data-page-break": "", class: "nbPageBreak", role: "separator" }, "Page break"],
  renderText: () => "",
});

/** The headings of the notebook, where the writer wants them listed, or its figures, tables or abbreviations. It follows them. */
export const Contents = Node.create({
  name: "contents",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    of: {
      default: "headings",
      parseHTML: (element: HTMLElement) => listOf(element.dataset.contents),
      renderHTML: ({ of }: Record<string, unknown>) => ({ "data-contents": listOf(of) }),
    },
  }),
  parseHTML: () => [{ tag: "nav[data-contents]" }],
  renderHTML: ({ HTMLAttributes }) => ["nav", HTMLAttributes],
  renderText: () => "",
  addNodeView() {
    return ({ editor, node }) => {
      const of = listOf(node.attrs.of);
      const dom = document.createElement("nav");
      dom.className = "nbContents";
      dom.contentEditable = "false";
      dom.setAttribute("aria-label", LISTS[of]);
      const show = () => showContents(editor, dom, of);
      show();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let numbered = isNumbered(editor.state);
      const onChange = ({ transaction }: { transaction: { docChanged: boolean } }) => {
        if (!transaction.docChanged && numbered === isNumbered(editor.state)) return;
        numbered = isNumbered(editor.state);
        clearTimeout(timer);
        timer = setTimeout(() => !editor.isDestroyed && show(), 200);
      };
      editor.on("transaction", onChange);
      return {
        dom,
        ignoreMutation: () => true,
        stopEvent: (event) => event.type === "click" || event.type === "keydown",
        destroy: () => {
          clearTimeout(timer);
          editor.off("transaction", onChange);
        },
      };
    };
  },
});

interface ListRow {
  words: string;
  depth: number;
  /** Where it leads, read again when it is pressed: it may have moved since. */
  at: () => number | undefined;
}
const HINTS: Record<ListOf, string> = {
  headings: "Headings you add are listed here.",
  figures: "Figures and pictures are listed here with their captions.",
  tables: "Tables are listed here with their captions.",
  abbreviations: "Abbreviations are listed here once one is spelled out, as in “randomized controlled trial (RCT)”.",
};

function rowsOf(editor: Editor, of: ListOf): ListRow[] {
  const { doc } = editor.state;
  if (of === "headings") {
    const headings = outlineOf(doc);
    const numbers = pageOf(doc.attrs.page).sections ? sectionNumbers(headings.map(({ text, pos }) => ({ text, level: Number(doc.nodeAt(pos)!.attrs.level) }))) : [];
    return headings.map(({ text, depth }, index) => ({ words: [numbers[index], text].filter(Boolean).join("  "), depth, at: () => outlineOf(editor.state.doc)[index]?.pos }));
  }
  if (of === "abbreviations") {
    const words: string[] = [];
    doc.descendants((node) => {
      if (node.isTextblock) words.push(node.textContent);
      return !node.isTextblock;
    });
    return abbreviationsIn(words).map(({ short, long }) => ({ words: `${short}  ${long}`, depth: 0, at: () => undefined }));
  }
  const kind = of === "figures" ? "Figure" : "Table";
  const found = () => itemsIn(editor.state.doc).filter((item) => item.kind === kind);
  return found().map(({ label, caption }, index) => ({ words: [isNumbered(editor.state) && `${label}.`, caption.trim() || (isNumbered(editor.state) ? "" : `${kind} without a caption`)].filter(Boolean).join(" "), depth: 0, at: () => found()[index]?.pos }));
}

function showContents(editor: Editor, dom: HTMLElement, of: ListOf): void {
  const title = document.createElement("p");
  title.textContent = LISTS[of];
  const rows = rowsOf(editor, of).map(({ words, depth, at }) => {
    const row = document.createElement(of === "abbreviations" ? "span" : "button");
    if (row instanceof HTMLButtonElement) row.type = "button";
    row.style.paddingLeft = `${depth * 18}px`;
    row.textContent = words;
    row.addEventListener("click", () => {
      const now = at();
      const element = now === undefined ? null : editor.view.nodeDOM(now);
      if (element instanceof HTMLElement) element.scrollIntoView({ block: "start" });
    });
    return row;
  });
  if (!rows.length) {
    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = HINTS[of];
    dom.replaceChildren(title, hint);
  } else dom.replaceChildren(title, ...rows);
}

export const Checklist = TaskList;
export const ChecklistItem = TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => `Done: ${node.textContent || "empty item"}` } });

// Pictures --------------------------------------------------------------------

/** Where a picture stands. Null is in the middle, with the writing above and below it. */
export type Stand = "left" | "right" | "wrapLeft" | "wrapRight";
export const STANDS: Array<{ value: Stand | null; label: string; hint?: string }> = [
  { value: "wrapLeft", label: "Left, text around it" },
  { value: "wrapRight", label: "Right, text around it" },
  { value: "left", label: "Left, on its own" },
  { value: null, label: "In the middle" },
  { value: "right", label: "Right, on its own" },
];
export const standOf = (held: unknown): Stand | null => STANDS.find(({ value }) => value === held)?.value ?? null;
export const isWrapped = (stand: Stand | null): boolean => stand === "wrapLeft" || stand === "wrapRight";
/** Words need room beside a picture. */
export const WRAPPED_SIZE = 45;
const MOST_WRAPPED = 75;
export const wrappedSize = (size: number | null | undefined): number => Math.min(size || WRAPPED_SIZE, MOST_WRAPPED);
