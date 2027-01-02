/**
 * Suggested edits: while they are on, what is typed is marked `suggestAdd` and what is deleted stays,
 * marked `suggestDelete`, until it is accepted or rejected. It is for words and what stands between
 * them. Pictures, tables and the breaks between paragraphs change at once. Everything else that reads
 * a notebook, here and on the server, leaves out what is suggested to go.
 */
import { Extension, Mark, type Editor, type JSONContent } from "@tiptap/core";
import { Fragment, type Mark as DocMark, type Node as DocNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep, type Mappable } from "@tiptap/pm/transform";

export const ADD = "suggestAdd";
export const DELETE = "suggestDelete";

const dated = {
  /** The day, for Word. */
  at: {
    default: null,
    parseHTML: (element: HTMLElement) => element.dataset.at ?? null,
    renderHTML: ({ at }: Record<string, unknown>) => (at ? { "data-at": at } : {}),
  },
};
/** Not inclusive: what is typed beside one, with suggestions off, is ordinary writing. */
export const SuggestAdd = Mark.create({ name: ADD, inclusive: false, excludes: DELETE, addAttributes: () => dated, parseHTML: () => [{ tag: "ins[data-suggest]" }], renderHTML: ({ HTMLAttributes }) => ["ins", { "data-suggest": "", ...HTMLAttributes }, 0] });
export const SuggestDelete = Mark.create({ name: DELETE, inclusive: false, excludes: ADD, addAttributes: () => dated, parseHTML: () => [{ tag: "del[data-suggest]" }], renderHTML: ({ HTMLAttributes }) => ["del", { "data-suggest": "", ...HTMLAttributes }, 0] });

const key = new PluginKey<boolean>("suggesting");
/** On a change that is not to become a suggestion itself. */
const PLAIN = "notSuggested";
export const asIs = (tr: Transaction): Transaction => tr.setMeta(PLAIN, true);
export const isSuggesting = (state: EditorState): boolean => key.getState(state) ?? false;
const has = (node: DocNode, name: string) => node.marks.some((mark) => mark.type.name === name);
const today = () => new Date().toISOString().slice(0, 10);

/** Words that were taken out, as they go back in: marked, and without those that were only suggested. */
function kept(removed: Fragment, mark: DocMark): Fragment {
  const nodes: DocNode[] = [];
  removed.forEach((node) => void (has(node, ADD) || nodes.push(node.mark(mark.addToSet(node.marks)))));
  return Fragment.fromArray(nodes);
}

const takes = (parent: DocNode) => parent.inlineContent && parent.type.allowsMarkType(parent.type.schema.marks[DELETE]);

function suggested(transactions: readonly Transaction[], before: EditorState, state: EditorState): Transaction | null {
  const { tr, schema } = state;
  const added = schema.marks[ADD].create({ at: today() });
  const removed = schema.marks[DELETE].create({ at: today() });
  const steps = transactions.flatMap((each) => each.steps.map((step, index) => ({ step, doc: each.docs[index] })));
  /** From after a step to the document as it is being changed here. */
  const onward = (index: number, pos: number, side: number) => tr.mapping.map(steps.slice(index + 1).reduce((at, { step }) => (step.getMap() as Mappable).map(at, side), pos), side);
  const held = before.selection;
  let caret: number | null = null;
  steps.forEach(({ step, doc }, index) => {
    if (!(step instanceof ReplaceStep)) return;
    const { from, to, slice } = step;
    const $from = doc.resolve(from);
    const inside = $from.sameParent(doc.resolve(to));
    if (to > from && (inside ? takes($from.parent) : steps.length === 1)) {
      // Deleted with the key before the words, the caret goes on to what stands after them.
      const forward = held.empty && held.from === from;
      if (inside) {
        const back = kept(doc.slice(from, to).content, removed);
        if (back.size) {
          const at = onward(index, from, -1);
          tr.insert(at, back);
          if (!slice.size) caret = forward ? at + back.size : at;
        }
      } else {
        // Over several paragraphs: they come back as they were, with their words marked.
        tr.step(step.invert(doc));
        const own: Array<[number, number]> = [];
        doc.nodesBetween(from, to, (node, pos, parent) => {
          if (!node.isInline || !parent || !takes(parent)) return;
          const [start, end] = [Math.max(from, pos), Math.min(to, pos + node.nodeSize)];
          if (has(node, ADD)) own.unshift([start, end]);
          else tr.addMark(start, end, removed);
        });
        let end = to;
        for (const [start, stop] of own) {
          tr.delete(start, stop);
          end -= stop - start;
        }
        caret = slice.size ? null : from;
        if (slice.size) {
          const size = tr.doc.content.size;
          tr.replaceRange(end, end, slice);
          const grown = tr.doc.content.size - size;
          tr.removeMark(end, end + grown, schema.marks[DELETE]).addMark(end, end + grown, added);
          caret = Math.min(end + grown, tr.doc.content.size);
        }
        return;
      }
    }
    if (!slice.size) return;
    const start = onward(index, from, 1);
    const end = onward(index, from + slice.size, -1);
    if (end > start) tr.removeMark(start, end, schema.marks[DELETE]).addMark(start, end, added);
  });
  if (!tr.docChanged) return null;
  if (caret !== null) tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(caret, tr.doc.content.size)), 1));
  return tr;
}

/** With suggestions off, words typed amid some that are to go are not to go themselves. */
function notDeleted(transactions: readonly Transaction[], state: EditorState): Transaction | null {
  const { tr, schema } = state;
  const maps = transactions.flatMap((each) => each.steps.map((step) => step));
  maps.forEach((step, index) => {
    if (!(step instanceof ReplaceStep) || step.to > step.from || !step.slice.size) return;
    const map = (pos: number, side: number) => maps.slice(index + 1).reduce((at, each) => each.getMap().map(at, side), pos);
    tr.removeMark(map(step.from, 1), map(step.from + step.slice.size, -1), schema.marks[DELETE]);
  });
  return tr.docChanged ? tr : null;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    suggesting: {
      setSuggesting: (on: boolean) => ReturnType;
    };
  }
}

export const Suggesting = Extension.create({
  name: "suggesting",
  // Before the rules that turn what is typed into something else.
  priority: 1000,
  addCommands: () => ({
    setSuggesting:
      (on) =>
      ({ tr, dispatch }) => {
        dispatch?.(tr.setMeta(key, on).setMeta("addToHistory", false));
        return true;
      },
  }),
  addProseMirrorPlugins: () => [
    new Plugin<boolean>({
      key,
      state: { init: () => false, apply: (tr, now) => (tr.getMeta(key) as boolean | undefined) ?? now },
      props: {
        // Typed with the mark from the start, a letter needs no second change.
        handleTextInput(view) {
          const { state } = view;
          const { $from, empty } = state.selection;
          const marks = state.storedMarks ?? $from.marks();
          if (!key.getState(state) || !empty || !takes($from.parent) || marks.some(({ type }) => type.name === ADD)) return false;
          view.dispatch(state.tr.setStoredMarks(state.schema.marks[ADD].create({ at: today() }).addToSet(marks.filter(({ type }) => type.name !== DELETE))));
          return false;
        },
      },
      appendTransaction(transactions, before, state) {
        // Undoing, what another window saved and what the editor itself keeps in order are no edits.
        const own = transactions.filter((tr) => tr.docChanged && !tr.getMeta("history$") && !tr.getMeta("appendedTransaction"));
        if (!own.length || transactions.some((tr) => tr.getMeta(PLAIN) || tr.getMeta("preventUpdate") || tr.getMeta("history$") || tr.getMeta("uiEvent") === "drop")) return null;
        const tr = key.getState(state) ? suggested(own, before, state) : notDeleted(own, state);
        return tr && asIs(tr);
      },
    }),
  ],
});

// Going through them ----------------------------------------------------------

export interface Change {
  from: number;
  to: number;
  added: boolean;
  deleted: boolean;
}

/** What stands together counts as one: a word and what it is to be replaced with. */
export function changesIn(doc: DocNode): Change[] {
  const found: Change[] = [];
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    const [added, deleted] = [has(node, ADD), has(node, DELETE)];
    if (!added && !deleted) return false;
    const last = found.at(-1);
    if (last?.to === pos) Object.assign(last, { to: pos + node.nodeSize, added: last.added || added, deleted: last.deleted || deleted });
    else found.push({ from: pos, to: pos + node.nodeSize, added, deleted });
    return false;
  });
  return found;
}

export const changeAt = (changes: Change[], pos: number): number => changes.findIndex(({ from, to }) => from <= pos && pos <= to);

/** Accepts or rejects these, in one step of undo. */
export function settle(editor: Editor, changes: Change[], accept: boolean): void {
  const { tr, schema } = editor.state;
  const goes = accept ? DELETE : ADD;
  for (const { from, to } of [...changes].reverse()) {
    const out: Array<[number, number]> = [];
    tr.doc.nodesBetween(from, to, (node, pos) => void (node.isInline && has(node, goes) && out.unshift([Math.max(from, pos), Math.min(to, pos + node.nodeSize)])));
    tr.removeMark(from, to, schema.marks[accept ? ADD : DELETE]);
    for (const [start, end] of out) {
      tr.delete(start, end);
      // A paragraph of which nothing is left goes too, unless it is all there is.
      const $at = tr.doc.resolve(start);
      if ($at.parent.isTextblock && !$at.parent.content.size && $at.depth && $at.node(-1).childCount > 1) tr.delete($at.before(), $at.after());
    }
  }
  if (tr.docChanged) editor.view.dispatch(asIs(tr));
}

// In a document that is read elsewhere ------------------------------------------

const marked = (node: JSONContent, name: string) => !!node.marks?.some(({ type }) => type === name);
export const isDeleted = (node: JSONContent): boolean => marked(node, DELETE);
export const suggestionOf = (node: JSONContent): { added: boolean; at: string | null } | null => {
  const mark = node.marks?.find(({ type }) => type === ADD || type === DELETE);
  return mark ? { added: mark.type === ADD, at: (mark.attrs?.at as string | null) ?? null } : null;
};
export function hasSuggestions(node: JSONContent): boolean {
  return marked(node, ADD) || isDeleted(node) || !!node.content?.some(hasSuggestions);
}

/** The writing as it is with every suggestion taken in. With `words`, those to go stay, still marked. */
export function accepted(node: JSONContent, { words = false } = {}): JSONContent {
  if (!node.content) return node;
  const content = node.content
    .filter((child) => !isDeleted(child) || (words && child.type === "text"))
    .filter((child) => words || !(child.content?.length && child.content.every(isDeleted)))
    .map((child) => accepted(child, { words }));
  return { ...node, content };
}
