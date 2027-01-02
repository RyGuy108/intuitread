/**
 * The numbers of a notebook's footnotes and, where the writer wants them, of its figures, tables and
 * equations. They follow from the order things stand in, so they are not kept in the document. Only
 * what a reference to one of them says is (`ownRef`), for whatever reads the document elsewhere; it
 * is set right here whenever something moves. The server counts the same way (`numbers_of` in
 * backend/app/services/notebooks.py).
 */
import { Extension, type JSONContent } from "@tiptap/core";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { isCounted, statementOf, STATEMENT_KINDS, type Statement } from "./notebook-statements";

export type Kind = "Figure" | "Table" | "Equation" | Statement;

export interface Numbered {
  kind: Kind;
  number: number;
  /** "Figure 2" */
  label: string;
  /** What references know it by, once there is one. */
  anchor: string | null;
}

/** What something is counted as. A picture from a paper that shows a table is a table here too. */
function kindOf(type: string | undefined, attrs: Record<string, unknown> = {}): Kind | null {
  if (type === "figure") return /^table\b/i.test(String(attrs.label ?? "")) ? "Table" : "Figure";
  if (type === "image") return "Figure";
  if (type === "table") return "Table";
  if (type === "statement") return isCounted(statementOf(attrs.kind)) ? statementOf(attrs.kind) : null;
  if (type !== "blockMath") return null;
  const latex = String(attrs.latex ?? "");
  // One that the writer numbered with \tag keeps that.
  return latex.trim() && !latex.includes("\\tag") ? "Equation" : null;
}

export type Counts = Partial<Record<Kind, number>>;
const NONE: Counts = { Figure: 0, Table: 0, Equation: 0 };
/** Theorems and the like are numbered in every notebook, the rest where the writer wants it. */
export const isStatement = (kind: Kind): kind is Statement => (STATEMENT_KINDS as string[]).includes(kind);
const counter = (counts: Counts = NONE) => {
  const now = { ...counts };
  return (kind: Kind, anchor: unknown): Numbered => {
    const number = (now[kind] = (now[kind] ?? 0) + 1);
    return { kind, number, label: `${kind} ${number}`, anchor: typeof anchor === "string" ? anchor : null };
  };
};

export interface OwnItem extends Numbered {
  pos: number;
  caption: string;
}

/** The figures, tables and equations in the editor. Those in the cells of a table are part of it. */
export function itemsIn(doc: DocNode): OwnItem[] {
  const count = counter();
  const found: OwnItem[] = [];
  doc.descendants((node, pos) => {
    const kind = kindOf(node.type.name, node.attrs);
    if (kind) found.push({ ...count(kind, node.attrs.anchor), pos, caption: String((isStatement(kind) ? node.attrs.title || node.textContent.slice(0, 80) : node.attrs.caption) ?? (kind === "Equation" ? node.attrs.latex : "") ?? "") });
    return node.type.name !== "table" && !node.isTextblock;
  });
  return found;
}

/** How many of each stand before a place, for a part that is copied from there. */
export const countsBefore = (doc: DocNode, pos: number): Counts =>
  itemsIn(doc).reduce<Counts>((counts, item) => (item.pos < pos ? { ...counts, [item.kind]: item.number } : counts), NONE);

export interface Numbers {
  /** Empty when the notebook doesn't number them. */
  items: ReadonlyMap<JSONContent, Numbered>;
  /** The same by what references know them by: the first, where a copy has the same. */
  byAnchor: ReadonlyMap<string, Numbered>;
  footnotes: ReadonlyMap<JSONContent, number>;
}

/** The numbers in a document that is exported. */
export function numbersOf({ doc, numbered, from }: { doc: JSONContent; numbered?: boolean; from?: Counts }): Numbers {
  const count = counter(from);
  const items = new Map<JSONContent, Numbered>();
  const byAnchor = new Map<string, Numbered>();
  const footnotes = new Map<JSONContent, number>();
  const walk = (node: JSONContent, inTable: boolean) => {
    if (node.type === "footnote") footnotes.set(node, footnotes.size + 1);
    const kind = inTable ? null : kindOf(node.type, node.attrs);
    if (kind && (numbered || isStatement(kind))) {
      const item = count(kind, node.attrs?.anchor);
      items.set(node, item);
      if (item.anchor && !byAnchor.has(item.anchor)) byAnchor.set(item.anchor, item);
    }
    for (const child of node.content ?? []) walk(child, inTable || node.type === "table");
  };
  walk(doc, false);
  return { items, byAnchor, footnotes };
}

/** "Figure 2. Its caption" */
export const numberedCaption = (item: Numbered | undefined, caption: string) => [item?.label, caption].filter(Boolean).join(". ");

// In the editor ---------------------------------------------------------------

export interface OwnRefAttrs {
  /** The anchor of what it refers to. */
  to: string;
  kind: Kind;
  /** What that is called now; "Figure ?" once it is gone. */
  label: string;
}

/** Each thing with an anchor, in order. */
function anchorsIn(doc: DocNode): Array<{ anchor: string; pos: number }> {
  const found: Array<{ anchor: string; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (typeof node.attrs.anchor === "string") found.push({ anchor: node.attrs.anchor, pos });
    return !node.isTextblock;
  });
  return found;
}

const key = new PluginKey<{ numbered: boolean; shown: DecorationSet }>("numbers");

/** Numbers are drawn beside what they belong to, by a rule in the stylesheet that reads `--number`. */
function shownIn(doc: DocNode, numbered: boolean): DecorationSet {
  const shown: Decoration[] = [];
  const mark = (pos: number, size: number, number: string) => shown.push(Decoration.node(pos, pos + size, { class: "nbNumbered", style: `--number: "${number}"` }));
  let footnotes = 0;
  doc.descendants((node, pos) => {
    if (node.type.name === "footnote") mark(pos, node.nodeSize, String(++footnotes));
  });
  for (const { pos, kind, number, label } of itemsIn(doc))
    if (isStatement(kind)) mark(pos, doc.nodeAt(pos)!.nodeSize, String(number));
    else if (numbered) mark(pos, doc.nodeAt(pos)!.nodeSize, kind === "Equation" ? `(${number})` : `${label}. `);
  return DecorationSet.create(doc, shown);
}

export const isNumbered = (state: EditorState): boolean => key.getState(state)?.numbered ?? false;

export const Numbering = Extension.create<{ numbered: boolean }>({
  name: "numbering",
  addOptions: () => ({ numbered: false }),
  addCommands() {
    return {
      setNumbered:
        (on) =>
        ({ tr, dispatch }) => {
          dispatch?.(tr.setMeta(key, on).setMeta("addToHistory", false));
          return true;
        },
    };
  },
  addProseMirrorPlugins() {
    const { numbered } = this.options;
    return [
      new Plugin({
        key,
        state: {
          init: (_, { doc }) => ({ numbered, shown: shownIn(doc, numbered) }),
          apply(tr, now) {
            const on = (tr.getMeta(key) as boolean | undefined) ?? now.numbered;
            return tr.docChanged || on !== now.numbered ? { numbered: on, shown: shownIn(tr.doc, on) } : now;
          },
        },
        props: { decorations: (state) => key.getState(state)?.shown },
        appendTransaction(transactions, before, { doc, tr }) {
          if (!transactions.some(({ docChanged }) => docChanged)) return null;
          // A copy of something gets no anchor: what refers to the one that was there goes on to do so.
          const anchors = anchorsIn(doc);
          if (new Set(anchors.map(({ anchor }) => anchor)).size < anchors.length) {
            const mapping = new Mapping(transactions.flatMap((each) => each.mapping.maps));
            const stood = new Map(anchorsIn(before.doc).map(({ anchor, pos }) => [anchor, mapping.mapResult(pos)]));
            for (const { anchor, pos } of anchors) {
              const same = anchors.filter((each) => each.anchor === anchor);
              const old = stood.get(anchor);
              const first = same.find((each) => old && !old.deleted && each.pos === old.pos) ?? same[0];
              if (pos !== first.pos) tr.setNodeAttribute(pos, "anchor", null);
            }
          }
          const labels = new Map(itemsIn(tr.doc).flatMap(({ anchor, label }) => (anchor ? [[anchor, label]] : [])));
          tr.doc.descendants((node, pos) => {
            if (node.type.name !== "ownRef") return;
            const { to, kind, label } = node.attrs as OwnRefAttrs;
            const now = labels.get(to) ?? `${kind} ?`;
            if (now !== label) tr.setNodeAttribute(pos, "label", now);
          });
          return tr.docChanged ? tr : null;
        },
      }),
    ];
  },
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    numbering: {
      /** Whether figures, tables and equations show their numbers. */
      setNumbered: (on: boolean) => ReturnType;
    };
  }
}
