/** Find and replace in a notebook. What is found is only marked on screen, never in the document. */
import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface Found {
  from: number;
  to: number;
  /** In the words of a paper, or a caption: they are found but not replaced. */
  fixed?: boolean;
}

export interface FindState {
  query: string;
  matchCase: boolean;
  found: Found[];
  /** Which one the writer is at, or -1. */
  at: number;
  /** Where the search started, or has come to. */
  from: number;
  marks: DecorationSet;
}

const NOTHING: FindState = { query: "", matchCase: false, found: [], at: -1, from: 0, marks: DecorationSet.empty };
const key = new PluginKey<FindState>("find");

/** Straight and curly quotes are the same to someone who types one. */
function pattern(query: string, matchCase: boolean): RegExp {
  const source = query
    .replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
    .replace(/['‘’]/g, "['‘’]")
    .replace(/["“”]/g, '["“”]')
    .replace(/[ \u00a0]/g, "[ \\u00a0]");
  return new RegExp(source, matchCase ? "gu" : "giu");
}

/** Everywhere the words stand, in the order they are read. */
export function findIn(doc: ProseMirrorNode, query: string, matchCase = false): Found[] {
  if (!query) return [];
  const words = pattern(query, matchCase);
  const found: Found[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      // Citations and equations in a line count as one character that nothing matches.
      const text = node.textBetween(0, node.content.size, "\ufffc", "\ufffc");
      for (const match of text.matchAll(words)) {
        const from = pos + 1 + match.index;
        found.push({ from, to: from + match[0].length });
      }
      return false;
    }
    const said = [node.attrs.quote, node.attrs.label, node.attrs.caption].filter((each) => typeof each === "string").join("\n");
    if (said && said.search(words) >= 0) found.push({ from: pos, to: pos + node.nodeSize, fixed: true });
    return true;
  });
  return found;
}

function look(doc: ProseMirrorNode, state: Omit<FindState, "found" | "at" | "marks">, at?: number): FindState {
  const found = findIn(doc, state.query, state.matchCase);
  const next = found.findIndex((each) => each.from >= state.from);
  const now = found.length ? (at ?? Math.max(0, next)) : -1;
  const marks = found.map(({ from, to, fixed }, index) => {
    const look = { class: index === now ? "nbFound now" : "nbFound" };
    return fixed ? Decoration.node(from, to, look) : Decoration.inline(from, to, look);
  });
  return { ...state, found, at: now, marks: DecorationSet.create(doc, marks) };
}

type Change = { query: string; matchCase: boolean; from?: number } | { at: number } | "close";

export const Find = Extension.create<{ onOpen: () => void }>({
  name: "find",
  addOptions: () => ({ onOpen: () => undefined }),
  addKeyboardShortcuts() {
    return {
      "Mod-f": () => {
        this.options.onOpen();
        return true;
      },
    };
  },
  addProseMirrorPlugins: () => [
    new Plugin<FindState>({
      key,
      state: {
        init: () => NOTHING,
        apply(transaction, state) {
          const change = transaction.getMeta(key) as Change | undefined;
          if (change === "close") return NOTHING;
          if (change && "query" in change) return look(transaction.doc, { ...state, ...change, from: change.from ?? state.from });
          if (change) return look(transaction.doc, { ...state, from: state.found[change.at]?.from ?? state.from }, change.at);
          if (!transaction.docChanged || !state.query) return state;
          return look(transaction.doc, { ...state, from: transaction.mapping.map(state.from) });
        },
      },
      props: { decorations: (state) => key.getState(state)?.marks },
    }),
  ],
});

export const findState = (state: EditorState): FindState => key.getState(state) ?? NOTHING;

/** Brings what the search is at into view, and puts the caret there for when it is closed. */
function show(editor: Editor): void {
  const { found, at } = findState(editor.state);
  const match = found[at];
  if (!match) return;
  const { doc, tr } = editor.state;
  tr.setSelection(!match.fixed ? TextSelection.create(doc, match.from, match.to) : doc.nodeAt(match.from)?.type.spec.tableRole ? TextSelection.near(doc.resolve(match.from)) : NodeSelection.create(doc, match.from));
  editor.view.dispatch(tr.scrollIntoView());
}

/** `from`: where to start looking, for a search that has just been opened. */
export function find(editor: Editor, query: string, matchCase: boolean, from?: number): void {
  editor.view.dispatch(editor.state.tr.setMeta(key, { query, matchCase, ...(from === undefined ? {} : { from }) } satisfies Change));
  show(editor);
}

export function findNext(editor: Editor, by: 1 | -1): void {
  const { found, at } = findState(editor.state);
  if (!found.length) return;
  editor.view.dispatch(editor.state.tr.setMeta(key, { at: (at + by + found.length) % found.length } satisfies Change));
  show(editor);
}

export function stopFinding(editor: Editor): void {
  if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, "close" satisfies Change));
}

/** Replaces the one the search is at and goes to the next. One that can't be replaced is passed over. */
export function replaceOne(editor: Editor, words: string): void {
  const { found, at } = findState(editor.state);
  const match = found[at];
  if (!match) return;
  if (match.fixed) return findNext(editor, 1);
  const { tr } = editor.state;
  // The marks of the words that were there, such as bold, stay.
  if (words) tr.insertText(words, match.from, match.to);
  else tr.delete(match.from, match.to);
  const { query, matchCase } = findState(editor.state);
  editor.view.dispatch(tr.setMeta(key, { query, matchCase, from: match.from + words.length } satisfies Change));
  show(editor);
}

/** Replaces all of them, as one step to undo. Says how many there were. */
export function replaceAll(editor: Editor, words: string): number {
  const matches = findState(editor.state).found.filter((each) => !each.fixed);
  if (!matches.length) return 0;
  const { tr } = editor.state;
  for (const { from, to } of [...matches].reverse()) {
    if (words) tr.insertText(words, from, to);
    else tr.delete(from, to);
  }
  editor.view.dispatch(tr);
  return matches.length;
}
