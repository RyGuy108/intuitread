/** The sections of a notebook as wholes: to move one with all that is in it. */
import type { Editor } from "@tiptap/core";
import type { Node as DocNode } from "@tiptap/pm/model";

import { asIs } from "./notebook-suggest";

export interface Section {
  /** Where its heading stands, and where the next section that is not inside it begins. */
  from: number;
  to: number;
  level: number;
}

/** Those that stand in the notebook itself, not in a quotation or a table. */
export function sectionsOf(doc: DocNode): Section[] {
  const sections: Section[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== "heading") return;
    const level = Number(node.attrs.level);
    for (const each of sections) if (each.to < 0 && each.level >= level) each.to = pos;
    sections.push({ from: pos, to: -1, level });
  });
  return sections.map((each) => (each.to < 0 ? { ...each, to: doc.content.size } : each));
}

/** Moves the section at `from` to stand before the place `to`. False where that changes nothing. */
export function moveSection(editor: Editor, from: number, to: number): boolean {
  const { doc, tr } = editor.state;
  const section = sectionsOf(doc).find((each) => each.from === from);
  if (!section || (to >= section.from && to <= section.to)) return false;
  const slice = doc.slice(section.from, section.to);
  tr.delete(section.from, section.to);
  const at = tr.mapping.map(to);
  tr.insert(at, slice.content);
  editor.view.dispatch(asIs(tr).scrollIntoView());
  return true;
}

/** Where a section goes with one step up or down: past the one beside it. Null at either end. */
export function stepOf(doc: DocNode, from: number, down: boolean): number | null {
  const sections = sectionsOf(doc);
  const own = sections.find((each) => each.from === from);
  if (!own) return null;
  if (down) return sections.find((each) => each.from === own.to)?.to ?? null;
  return sections.filter((each) => each.from < own.from && each.level <= own.level).at(-1)?.from ?? null;
}
