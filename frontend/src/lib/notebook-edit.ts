import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { dropPoint } from "@tiptap/pm/transform";

import { addToOutline, outlineAt } from "./notebook-argument";
import { clipNodes, type Clip } from "./notebook-clips";
import { answerAt, fillWith } from "./notebook-evidence";
import { claimAt } from "./note-sources";
import type { Writing } from "./notebook-notes";

type Papers = ReadonlyArray<{ id: string; title: string }>;

/** Puts a clip where it was dropped, or else where the writer is. */
export function insertClip(editor: Editor, clip: Clip, papers: Papers, at?: number): void {
  const answer = clip.type === "passage" || clip.type === "margin" ? answerAt(editor.state.doc, at ?? editor.state.selection.from) : null;
  if (answer && (clip.type === "passage" || clip.type === "margin")) {
    const { paperId, page, noteId, work } = clip;
    const source = { paperId, page, noteId, work };
    if (clip.type === "margin") fillWith(editor, answer, { ...source, noteKind: "margin" }, clip.text.replace(/\s+/g, " "));
    else fillWith(editor, answer, { ...source, pageEnd: clip.pageEnd, quote: clip.quote, noteKind: clip.noteKind });
    return;
  }
  const nodes = clipNodes(clip, papers);
  const outline = clip.type === "citation" ? null : outlineAt(editor.state.doc, at ?? editor.state.selection.to);
  // On which side of a claim it is, only the writer can say.
  if (outline && addToOutline(editor, outline.pos, outline.side ?? "unsure", nodes, { after: outline.after })) return;
  if (clip.type === "citation") insertInline(editor, nodes, at ?? editor.state.selection.to);
  else insertBlocks(editor, nodes, at ?? editor.state.selection.to, { dropped: at !== undefined });
}

/**
 * Puts blocks of their own into the writing: after the paragraph at `at` or, when they were
 * `dropped` there, before or after it, whichever is nearer. An empty paragraph gives way to them.
 * The caret goes on after them, unless it is to `stay` where it is. Returns where they start.
 */
export function insertBlocks(editor: Editor, nodes: JSONContent[], at: number, { dropped = false, stay = false } = {}): number {
  const { doc } = editor.state;
  const blocks = nodes.map((node) => editor.schema.nodeFromJSON(node));
  let from = dropped ? dropPoint(doc, at, new Slice(Fragment.from(blocks), 0, 0)) : null;
  let to = from;
  const $at = doc.resolve(at);
  const top = $at.depth ? $at.node(1) : null;
  if (dropped && $at.depth === 1 && top!.isTextblock && !top!.content.size) {
    from = $at.before(1);
    to = $at.after(1);
  } else if (from === null) {
    if (!top) from = to = $at.pos;
    else {
      to = $at.after(1);
      from = top.isTextblock && !top.content.size ? $at.before(1) : to;
    }
  }
  const end = from + blocks.reduce((sum, node) => sum + node.nodeSize, 0);
  // Somewhere to go on writing.
  const last = to! >= doc.content.size;
  const chain = editor.chain().insertContentAt({ from, to: to! }, last ? [...nodes, { type: "paragraph" }] : nodes, { updateSelection: false });
  if (!stay)
    chain
      .command(({ tr }) => !!tr.setSelection(Selection.near(tr.doc.resolve(end))))
      .scrollIntoView()
      .focus();
  chain.run();
  return from;
}

/** Starts an argument outline where the writer is, at its claim. */
export function insertOutline(editor: Editor): void {
  const at = insertBlocks(editor, [{ type: "argument", content: [{ type: "paragraph" }] }], editor.state.selection.to);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at + 2)));
}

/** Takes over a later version of the writing: only what differs, so the caret and the view stay. */
export function takeOver(editor: Editor, content: JSONContent): void {
  const { doc, tr } = editor.state;
  const next = editor.schema.nodeFromJSON(content);
  const start = doc.content.findDiffStart(next.content);
  const end = doc.content.findDiffEnd(next.content);
  if (start !== null && end) {
    // Repeated words can make the two ends overlap.
    const overlap = Math.max(0, start - Math.min(end.a, end.b));
    tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap));
  }
  if (JSON.stringify(doc.attrs.page) !== JSON.stringify(next.attrs.page)) tr.setDocAttribute("page", next.attrs.page);
  if (!tr.docChanged) return;
  // Undo here is for what was written here, and nothing here needs to be saved.
  editor.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true));
}

/** Something within a line, with a space on each side where there is none. */
export function insertInline(editor: Editor, nodes: JSONContent[], from: number, to = from, { stay = false } = {}): void {
  const { doc } = editor.state;
  const $from = doc.resolve(from);
  const before = $from.parent.isTextblock ? doc.textBetween($from.start(), from, "\n", "\ufffc").at(-1) : undefined;
  const after = doc.textBetween(to, Math.min(to + 1, doc.content.size), "\n", "\ufffc");
  editor
    .chain()
    .focus()
    .insertContentAt(
      { from, to },
      [
        ...(before && !/[\s(“"‘]/.test(before) ? [{ type: "text", text: " " }] : []),
        ...nodes,
        ...(!after || /[\p{L}\p{N}\ufffc]/u.test(after) ? [{ type: "text", text: " " }] : []),
      ],
      { updateSelection: !stay },
    )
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

/** What is selected, or else the sentence at the caret, to find a source for, and where that ends. */
export function sentenceAt(editor: Editor): { text: string; end: number } | null {
  const { doc, selection } = editor.state;
  const { from, to, $from, $to } = selection;
  if (!$to.parent.isTextblock || $to.parent.type.name === "codeBlock") return null;
  const start = $to.start();
  // One character for each place in the line, so that the two count alike.
  const line = doc.textBetween(start, $to.end(), "\n", (node) => (node.type.name === "hardBreak" ? "\n" : "\ufffc"));
  const claim = claimAt(line, $from.sameParent($to) ? from - start : 0, to - start);
  if (!claim) return null;
  const said = $from.sameParent($to) ? claim.text : doc.textBetween(from, to, " ", " ");
  return { text: said.replace(/\ufffc/g, " ").replace(/\s+/g, " ").trim(), end: start + claim.end };
}

/** Cites a work for the sentence that ends at `end`: before its full stop, after what it cites already.
 * The caret stays, so that the writer goes on where they were. */
export function citeSentence(editor: Editor, citation: JSONContent, end: number): void {
  const { doc } = editor.state;
  const $end = doc.resolve(Math.min(end, doc.content.size));
  if (!$end.parent.isTextblock) return insertInline(editor, [citation], editor.state.selection.to);
  const cited = (node: { type: { name: string } }) => (node.type.name === "citation" ? "\ufffc" : "\ufffd");
  const before = doc.textBetween($end.start(), $end.pos, "\n", cited);
  const at = $end.pos - /[.!?,;:]*$/.exec(before)![0].length;
  const after = doc.textBetween(at, $end.end(), "\n", cited);
  const place = at + /^(?:\s*\ufffc)*/.exec(after)![0].length;
  insertInline(editor, [citation], place, place, { stay: true });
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

/** What is being typed after a "/" at the start of a line or after a space, to add something there. */
export function openSlash(editor: Editor): OpenCite | null {
  const { selection, doc } = editor.state;
  const { $from, empty, from } = selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.name === "codeBlock") return null;
  const before = doc.textBetween($from.start(), from, "\n", "\ufffc");
  const match = /(?:^|\s)\/((?:\p{L}[\p{L}\d ]{0,24})?)$/u.exec(before);
  return match && { query: match[1], from: from - match[1].length - 1, to: from };
}

/** A paragraph, list item or other part of the writing that can be moved as one. */
export interface Block {
  pos: number;
  /** The element that shows it. */
  element: HTMLElement;
}

/** The block at a height on the screen: an item in a list, or else what is at the top level. */
export function blockAt(editor: Editor, y: number): Block | null {
  const { view } = editor;
  const root = view.dom.getBoundingClientRect();
  if (y < root.top || y > root.bottom) return null;
  // Asks the page what is there, as measuring every block of a long notebook would be slow.
  const inside = document.elementsFromPoint(root.left + root.width / 2, y).find((each) => view.dom.contains(each) && each !== view.dom);
  if (!inside) return null;
  let element: Element = inside;
  while (element.parentElement !== view.dom) element = element.parentElement!;
  if (element.matches("ul, ol")) {
    const item = [...element.querySelectorAll("li")].findLast((each) => {
      const box = each.getBoundingClientRect();
      return box.top <= y && y <= box.bottom;
    });
    if (item) element = item;
  }
  const pos = view.posAtDOM(element.parentElement!, [...element.parentElement!.childNodes].indexOf(element as ChildNode));
  return element instanceof HTMLElement && editor.state.doc.nodeAt(pos) ? { pos, element } : null;
}

/** Selects a block and gives it to a drag, for this notebook or another one. */
export function carryBlock(editor: Editor, pos: number, data: DataTransfer, element: HTMLElement): void {
  const { view } = editor;
  const selection = NodeSelection.create(view.state.doc, pos);
  view.dispatch(view.state.tr.setSelection(selection));
  const slice = selection.content();
  const { dom, text } = view.serializeForClipboard(slice);
  data.clearData();
  data.setData("text/html", dom.innerHTML);
  data.setData("text/plain", text);
  data.effectAllowed = "copyMove";
  data.setDragImage(element, 0, 0);
  view.dragging = { slice, move: true };
}

/** Swaps a block with the one before or after it. False at the end. */
export function moveBlock(editor: Editor, pos: number, by: -1 | 1): boolean {
  const { doc, tr } = editor.state;
  const $pos = doc.resolve(pos);
  const node = $pos.nodeAfter;
  const other = by < 0 ? $pos.nodeBefore : $pos.parent.maybeChild($pos.index() + 1);
  if (!node || !other) return false;
  const to = by < 0 ? pos - other.nodeSize : pos + other.nodeSize;
  tr.delete(pos, pos + node.nodeSize).insert(to, node);
  editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(to + 1))).scrollIntoView());
  return true;
}

/** The drag of a block has ended, wherever it was dropped. */
export function letGoOfBlock(editor: Editor): void {
  if (!editor.isDestroyed) editor.view.dragging = null;
}
