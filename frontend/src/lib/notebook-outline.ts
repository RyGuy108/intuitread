import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import { linkWords, type NotebookLinkAttrs } from "./notebook-schema";

export interface Heading {
  text: string;
  /** How deep it is among the headings above it, from 0: skipping a level doesn't indent twice. */
  depth: number;
  /** Where it stands in the document. */
  pos: number;
}

/** The headings of a notebook, in order. Empty ones are left out. */
export function outlineOf(doc: ProseMirrorNode): Heading[] {
  const headings: Heading[] = [];
  const above: number[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const text = node.textBetween(0, node.content.size, " ", (leaf) => (leaf.type.name === "inlineMath" ? String(leaf.attrs.latex) : leaf.type.name === "notebookLink" ? linkWords(leaf.attrs as NotebookLinkAttrs) : "")).trim();
      const level = Number(node.attrs.level);
      if (!text) return false;
      while (above.length && above.at(-1)! >= level) above.pop();
      headings.push({ text, depth: above.length, pos });
      above.push(level);
    }
    return !node.isTextblock;
  });
  return headings;
}

/** Which heading's section is at the top of the view, given how far down each one stands. */
export function sectionAt(tops: number[], line: number): number {
  let at = -1;
  for (const [index, top] of tops.entries()) if (top <= line) at = index;
  return at;
}
