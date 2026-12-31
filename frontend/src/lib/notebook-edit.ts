import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { dropPoint } from "@tiptap/pm/transform";

import { clipNodes, type Clip } from "./notebook-clips";
import type { Writing } from "./notebook-notes";

type Papers = ReadonlyArray<{ id: string; title: string }>;

/** Puts a clip where it was dropped, or else where the writer is. */
export function insertClip(editor: Editor, clip: Clip, papers: Papers, at?: number): void {
  const nodes = clipNodes(clip, papers);
  const { doc, selection } = editor.state;
  if (clip.type === "citation") {
    insertInline(editor, nodes, at ?? selection.to);
    return;
  }
  let from = at === undefined ? null : dropPoint(doc, at, new Slice(Fragment.from(nodes.map((node) => editor.schema.nodeFromJSON(node))), 0, 0));
  let to = from;
  if (at !== undefined) {
    // Dropped on an empty line, it takes that line.
    const $at = doc.resolve(at);
    if ($at.depth === 1 && $at.parent.isTextblock && !$at.parent.content.size) {
      from = $at.before(1);
      to = $at.after(1);
    }
  }
  if (from === null) {
    // After the paragraph being written, or in its place while it is empty.
    const $at = at === undefined ? selection.$to : doc.resolve(at);
    if ($at.depth === 0) from = to = $at.pos;
    else {
      const top = $at.node(1);
      to = $at.after(1);
      from = top.isTextblock && !top.content.size ? $at.before(1) : to;
    }
  }
  const size = nodes.reduce((sum, node) => sum + editor.schema.nodeFromJSON(node).nodeSize, 0);
  const end = from + size;
  // Somewhere to go on writing.
  const last = to! >= doc.content.size;
  editor
    .chain()
    .insertContentAt({ from, to: to! }, last ? [...nodes, { type: "paragraph" }] : nodes)
    .setTextSelection(Math.min(end + 1, end + (last ? 1 : 0) || end))
    .scrollIntoView()
    .focus()
    .run();
}

/** Takes over a later version of the writing: only what differs, so the caret and the view stay. */
export function takeOver(editor: Editor, content: JSONContent): void {
  const { doc, tr } = editor.state;
  const next = editor.schema.nodeFromJSON(content);
  const start = doc.content.findDiffStart(next.content);
  const end = doc.content.findDiffEnd(next.content);
  if (start === null || !end) return;
  // Repeated words can make the two ends overlap.
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap));
  // Undo here is for what was written here, and nothing here needs to be saved.
  editor.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true));
}

/** Something within a line, with a space on each side where there is none. */
export function insertInline(editor: Editor, nodes: JSONContent[], from: number, to = from): void {
  const { doc } = editor.state;
  const $from = doc.resolve(from);
  const before = $from.parent.isTextblock ? doc.textBetween($from.start(), from, "\n", "\ufffc").at(-1) : undefined;
  const after = doc.textBetween(to, Math.min(to + 1, doc.content.size), "\n", "\ufffc");
  editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, [
      ...(before && !/[\s(“"‘]/.test(before) ? [{ type: "text", text: " " }] : []),
      ...nodes,
      ...(!after || /[\p{L}\p{N}\ufffc]/u.test(after) ? [{ type: "text", text: " " }] : []),
    ])
    .run();
}

/** What the writer is busy with: the selected words, the paragraph and its section. */
export function writingAt(editor: Editor): Omit<Writing, "question"> {
  const { doc, selection } = editor.state;
  const { $from, from, to } = selection;
  let heading = "";
  doc.nodesBetween(0, from, (node, at) => {
    if (node.type.name === "heading" && at < from) heading = node.textContent;
    return !node.isTextblock;
  });
  const paragraph = $from.parent.isTextblock && $from.parent.type.name !== "heading" ? doc.textBetween($from.start(), $from.end(), " ", " ") : "";
  // On an empty line the paragraph before it is what the writer has in mind.
  const before = paragraph.trim() || $from.depth === 0 ? "" : (doc.childBefore($from.before(1)).node?.textContent ?? "");
  return { selection: doc.textBetween(from, to, " ", " ").trim(), paragraph: paragraph.trim() || before, heading };
}

export interface OpenCite {
  query: string;
  from: number;
  to: number;
}

/** The @query being typed at the caret, if any. */
export function openCite(editor: Editor): OpenCite | null {
  const { selection, doc } = editor.state;
  const { $from, empty, from } = selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.name === "codeBlock") return null;
  const before = doc.textBetween($from.start(), from, "\n", "\ufffc");
  const match = /(?:^|[\s(“"\ufffc])@([^@\n\ufffc]{0,60})$/.exec(before);
  if (!match || /^\s/.test(match[1])) return null;
  return { query: match[1], from: from - match[1].length - 1, to: from };
}
