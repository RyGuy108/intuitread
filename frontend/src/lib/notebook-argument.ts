/**
 * An argument outline: a claim, and the notes that support it, disagree with it or leave it open.
 * It stands at the top level of a notebook, never in something else. A group is only there while
 * something is in it. What is in one is ordinary writing, so that a passage keeps its link to the
 * paper. The server knows both nodes too (backend/app/services/notebooks.py).
 */
import { Node, type Editor, type JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as DocNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, Selection, TextSelection, type EditorState } from "@tiptap/pm/state";

export type Side = "supports" | "disagrees" | "unsure";
export const SIDES: Record<Side, string> = { supports: "Supports", disagrees: "Disagrees", unsure: "Unsure" };
/** In the order they are shown. */
export const SIDE_ORDER = Object.keys(SIDES) as Side[];
const sideOf = (value: unknown): Side => (SIDE_ORDER.includes(value as Side) ? (value as Side) : "unsure");

/** Argument outlines stand beside blocks, not among them, so that none gets into a list or a table. */
export const NotebookDocument = Node.create({ name: "doc", topNode: true, content: "(block | outline)+", addAttributes: () => ({ page: { default: null, rendered: false } }) });

export const ArgumentGroup = Node.create({
  name: "argumentGroup",
  content: "block+",
  isolating: true,
  defining: true,
  selectable: false,
  addAttributes: () => ({
    side: {
      default: "unsure",
      parseHTML: (element: HTMLElement) => sideOf(element.dataset.argumentSide),
      renderHTML: ({ side }: Record<string, unknown>) => ({ "data-argument-side": sideOf(side) }),
    },
  }),
  parseHTML: () => [{ tag: "section[data-argument-side]", contentElement: "div" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "section",
    { class: "nbArgumentGroup", ...HTMLAttributes },
    ["p", { class: "nbArgumentLabel", contenteditable: "false" }, SIDES[sideOf(node.attrs.side)]],
    ["div", 0],
  ],
});

export const ArgumentNode = Node.create({
  name: "argument",
  group: "outline",
  content: "paragraph argumentGroup*",
  isolating: true,
  defining: true,
  addAttributes: () => ({
    folded: {
      default: false,
      parseHTML: (element: HTMLElement) => element.hasAttribute("data-folded"),
      renderHTML: ({ folded }: Record<string, unknown>) => (folded ? { "data-folded": "" } : {}),
    },
  }),
  parseHTML: () => [{ tag: "div[data-argument]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", { "data-argument": "", ...HTMLAttributes }, 0],
  addKeyboardShortcuts() {
    return { Enter: ({ editor }) => leaveWithEnter(editor), Backspace: ({ editor }) => backspaceAtStart(editor) };
  },
  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction(transactions, _before, state) {
        const tr = transactions.some(({ docChanged }) => docChanged) ? withoutEmptyGroups(state) : null;
        if (tr) return tr;
        // The caret came to something that is folded away, as from a search or a link.
        const { $from } = state.selection;
        if (!transactions.some(({ selectionSet }) => selectionSet) || $from.depth < 2 || !isArgument($from.node(1)) || !$from.node(1).attrs.folded) return null;
        return $from.index(1) ? state.tr.setNodeAttribute($from.before(1), "folded", false).setMeta("addToHistory", false) : null;
      },
    }),
  ],
});

const isArgument = (node: DocNode) => node.type.name === "argument";

function withoutEmptyGroups(state: EditorState) {
  const { doc, tr, selection } = state;
  const empty: Array<{ from: number; to: number }> = [];
  doc.forEach((top, offset) => {
    if (!isArgument(top)) return;
    top.forEach((group, inside) => {
      if (group.type.name !== "argumentGroup" || !group.children.every((each) => each.type.name === "paragraph" && !each.content.size)) return;
      empty.push({ from: offset + 1 + inside, to: offset + 1 + inside + group.nodeSize });
    });
  });
  for (const { from, to } of empty.reverse()) {
    tr.delete(from, to);
    if (selection.from > from && selection.from < to) tr.setSelection(Selection.near(tr.doc.resolve(from), -1));
  }
  return empty.length ? tr : null;
}

/** The caret goes on below the outline: from its claim, and from an empty line at the end of a group. */
function leaveWithEnter(editor: Editor): boolean {
  const { doc, selection, tr } = editor.state;
  const { $from, empty } = selection;
  if (!empty || $from.depth < 2 || !isArgument($from.node(1))) return false;
  const group = $from.depth === 3 && $from.node(2);
  if (group && !($from.parent.type.name === "paragraph" && !$from.parent.content.size && $from.index(2) === group.childCount - 1 && group.childCount > 1)) return false;
  if (!group && $from.depth !== 2) return false;
  if (group) tr.delete($from.before(), $from.after());
  const after = tr.mapping.map($from.after(1));
  const next = doc.nodeAt($from.after(1));
  if (next?.type.name !== "paragraph" || next.content.size) tr.insert(after, editor.schema.nodes.paragraph.create());
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
  return true;
}

/** At the start of a claim or a group there is nothing to join. An outline with nothing in it goes. */
function backspaceAtStart(editor: Editor): boolean {
  const { selection, tr } = editor.state;
  const { $from, empty } = selection;
  if (!empty || $from.parentOffset || $from.depth < 2 || !isArgument($from.node(1))) return false;
  const argument = $from.node(1);
  if ($from.depth === 2) {
    if (argument.childCount > 1 || argument.textContent || $from.parent.content.size) return true;
    const at = $from.before(1);
    tr.replaceWith(at, $from.after(1), editor.schema.nodes.paragraph.create());
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
    return true;
  }
  if ($from.depth !== 3 || $from.index(2)) return false;
  if (!$from.parent.content.size) {
    tr.delete($from.before(), $from.after());
    editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve($from.before(2)), -1)));
  }
  return true;
}

export interface OutlineAt {
  pos: number;
  /** The group that the place is in; null in the claim. */
  side: Side | null;
  /** The end of the note it is in, for what comes after it. */
  after: number | null;
}

/** The outline around a place, if it is in one. */
export function outlineAt(doc: DocNode, at: number): OutlineAt | null {
  const $at: ResolvedPos = doc.resolve(Math.min(at, doc.content.size));
  if (!$at.depth || !isArgument($at.node(1))) return null;
  const inGroup = $at.depth >= 2 && $at.node(2).type.name === "argumentGroup";
  return { pos: $at.before(1), side: inGroup ? sideOf($at.node(2).attrs.side) : null, after: inGroup ? ($at.depth > 2 ? $at.after(3) : $at.pos) : null };
}

/** The outline that the writer is at: the one around the caret, or else the last before it, or the first. */
export function outlineNear(doc: DocNode, at: number): { pos: number; claim: string } | null {
  let near: { pos: number; claim: string } | null = null;
  doc.forEach((node, pos) => {
    if (isArgument(node) && (!near || pos <= at)) near = { pos, claim: node.child(0).textContent.trim() };
  });
  return near;
}

/** What can stand in a group. Something within a line gets a line of its own. */
export function asNotes(nodes: JSONContent[]): JSONContent[] {
  return nodes.flatMap((node) => {
    if (node.type === "argument" || node.type === "argumentGroup") return asNotes(node.content ?? []);
    return node.type === "citation" || node.type === "text" ? [{ type: "paragraph", content: [node] }] : [node];
  });
}

/**
 * Puts notes under a claim, on one side of it: after the note that ends at `after`, or else last.
 * `cut` is where they stood before, when they are moved. The caret stays where the writer has it.
 */
export function addToOutline(editor: Editor, pos: number, side: Side, notes: JSONContent[], { after = null, cut }: { after?: number | null; cut?: { from: number; to: number } } = {}): boolean {
  const { state } = editor;
  const argument = state.doc.nodeAt(pos);
  const nodes = asNotes(notes).map((note) => state.schema.nodeFromJSON(note));
  if (!argument || !isArgument(argument) || !nodes.length) return false;
  const { tr } = state;
  let at = pos + 1 + argument.child(0).nodeSize;
  let group: DocNode | null = null;
  for (const each of argument.children.slice(1)) {
    const order = SIDE_ORDER.indexOf(sideOf(each.attrs.side)) - SIDE_ORDER.indexOf(side);
    if (order > 0) break;
    if (!order) {
      group = each;
      break;
    }
    at += each.nodeSize;
  }
  if (group) tr.insert(after ?? at + group.nodeSize - 1, nodes);
  else tr.insert(at, state.schema.nodes.argumentGroup.create({ side }, nodes));
  if (argument.attrs.folded) tr.setNodeAttribute(pos, "folded", false);
  if (cut) {
    const [from, to] = [tr.mapping.map(cut.from, 1), tr.mapping.map(cut.to, -1)];
    const $from = tr.doc.resolve(from);
    // A group that gives its only note away goes too.
    if ($from.parent.type.name === "argumentGroup" && $from.parentOffset === 0 && to === $from.end()) tr.delete($from.before(), $from.after());
    else tr.delete(from, to);
  }
  editor.view.dispatch(closeHistory(tr));
  return true;
}

export function setFolded(editor: Editor, pos: number, folded: boolean): void {
  const { state } = editor;
  const argument = state.doc.nodeAt(pos);
  if (!argument || !isArgument(argument)) return;
  const { tr } = state;
  const inside = outlineAt(state.doc, state.selection.from);
  // The caret can't stay in what is folded away.
  if (folded && inside?.pos === pos && inside.side) tr.setSelection(TextSelection.create(tr.doc, pos + 1 + argument.child(0).nodeSize - 1));
  // How it is shown is nothing to undo.
  editor.view.dispatch(tr.setNodeAttribute(pos, "folded", folded).setMeta("addToHistory", false));
}

/** An outline as ordinary writing: what names it and its groups, and the notes under each. */
function opened(node: JSONContent, claim: (content: JSONContent[]) => JSONContent, label: (words: string) => JSONContent): JSONContent[] {
  const children = node.content ?? [];
  if (node.type === "argumentGroup") return [label(SIDES[sideOf(node.attrs?.side)]), ...children];
  const [first, ...groups] = children;
  return [...(first?.type === "paragraph" && first.content?.length ? [claim(first.content)] : []), ...groups.flatMap((group) => opened(group, claim, label))];
}

const marked = (node: JSONContent, type: string): JSONContent =>
  node.type !== "text" || node.marks?.some((mark) => mark.type === type) ? node : { ...node, marks: [...(node.marks ?? []), { type }] };

/** A document for a file: its outlines as a claim in bold, and the name of each group over its notes. */
export function withoutOutlines(doc: JSONContent): JSONContent {
  const content = (doc.content ?? []).flatMap((node) =>
    node.type === "argument" || node.type === "argumentGroup"
      ? opened(
          node,
          (words) => ({ type: "paragraph", content: words.map((each) => marked(each, "bold")) }),
          (words) => ({ type: "paragraph", content: [marked({ type: "text", text: words }, "italic")] }),
        )
      : [node],
  );
  return { ...doc, content };
}

/** Makes headings of an outline, with its notes under them as they are. One step to undo. */
export function turnIntoHeadings(editor: Editor, pos: number): void {
  const { state } = editor;
  const argument = state.doc.nodeAt(pos);
  if (!argument || !isArgument(argument)) return;
  // Under the heading it stands below, with room for the groups under its own.
  let above = 0;
  state.doc.forEach((node, offset) => {
    if (node.type.name === "heading" && offset < pos) above = Number(node.attrs.level);
  });
  const level = Math.min(above + 1, 2);
  const nodes = opened(
    argument.toJSON() as JSONContent,
    (content) => ({ type: "heading", attrs: { level }, content }),
    (text) => ({ type: "heading", attrs: { level: level + 1 }, content: [{ type: "text", text }] }),
  );
  const tr = closeHistory(state.tr).replaceWith(pos, pos + argument.nodeSize, nodes.length ? nodes.map((node) => state.schema.nodeFromJSON(node)) : state.schema.nodes.paragraph.create());
  editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(pos))).scrollIntoView());
  editor.view.focus();
}
