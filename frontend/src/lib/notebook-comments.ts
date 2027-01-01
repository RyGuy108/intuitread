/**
 * Comments on the words of a notebook. They are kept beside the document, never in it, so that no
 * copy or export has them. Each knows its words by what they say and what is around them, and while
 * the notebook is open its place moves along with what is written.
 */
import { Extension, type Editor } from "@tiptap/core";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** The words, and some of what is around them. */
export interface CommentPlace {
  quote: string;
  before: string;
  after: string;
}

export interface NotebookComment extends CommentPlace {
  id: string;
  /** Of a reply: the comment it answers. */
  thread_id: string | null;
  body: string;
  /** What a visitor called themselves. Empty when the notebook's owner wrote it. */
  author: string;
  created_at: string;
  resolved_at: string | null;
}

export interface Thread {
  first: NotebookComment;
  replies: NotebookComment[];
}

export function threadsOf(comments: NotebookComment[]): Thread[] {
  return comments.filter(({ thread_id }) => !thread_id).map((first) => ({ first, replies: comments.filter(({ thread_id }) => thread_id === first.id) }));
}

const MOST_WORDS = 2000;
const AROUND = 40;
/** Stands where something other than letters is: a citation, an equation or a figure. */
const THING = "\ufffc";

interface Piece {
  /** Where it starts in the text, and in the document. */
  at: number;
  pos: number;
  size: number;
}

/** All the words of the document, with what it takes to get from a letter to its place. */
function read(doc: DocNode): { text: string; pieces: Piece[] } {
  const pieces: Piece[] = [];
  let text = "";
  const add = (words: string, pos: number) => {
    pieces.push({ at: text.length, pos, size: words.length });
    text += words;
  };
  doc.descendants((node, pos) => {
    if (node.isText) add(node.text!, pos);
    else if (node.isLeaf) add(node.type.name === "hardBreak" ? "\n" : THING, pos);
    else if (node.isTextblock) text += "\n";
  });
  return { text, pieces };
}

export interface Range {
  from: number;
  to: number;
}

/** The words between two places. Null when there are none there. */
export function placeAt(doc: DocNode, { from, to }: Range): CommentPlace | null {
  const { text, pieces } = read(doc);
  let start = -1;
  let end = -1;
  for (const { at, pos, size } of pieces) {
    if (pos + size <= from || pos >= to) continue;
    if (start < 0) start = at + Math.max(0, from - pos);
    end = at + Math.min(size, to - pos);
  }
  if (start < 0) return null;
  end = Math.min(end, start + MOST_WORDS);
  const quote = text.slice(start, end);
  if (!/[^\s\ufffc]/.test(quote)) return null;
  return { quote, before: text.slice(Math.max(0, start - AROUND), start), after: text.slice(end, end + AROUND) };
}

const sameEnd = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a.at(-1 - n) === b.at(-1 - n)) n++;
  return n;
};
const sameStart = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/** Where each of these is now: of words that stand there more than once, those with the most alike
 * around them. Null where the words are gone. */
export function findPlaces(doc: DocNode, places: CommentPlace[]): Array<Range | null> {
  if (!places.length) return [];
  const { text, pieces } = read(doc);
  const posOf = (at: number) => {
    const piece = pieces.findLast((each) => each.at <= at)!;
    return piece.pos + at - piece.at;
  };
  return places.map(({ quote, before, after }) => {
    let best = -1;
    let most = -1;
    for (let at = quote ? text.indexOf(quote) : -1; at >= 0; at = text.indexOf(quote, at + 1)) {
      const alike = sameEnd(text.slice(Math.max(0, at - AROUND), at), before) + sameStart(text.slice(at + quote.length, at + quote.length + AROUND), after);
      if (alike > most) [best, most] = [at, alike];
    }
    // The last letter, and not the place after it, which may be in the next paragraph.
    return best < 0 ? null : { from: posOf(best), to: posOf(best + quote.length - 1) + 1 };
  });
}

// In the editor ----------------------------------------------------------------

/** A thread and where its words are; null when they are gone. */
interface Marked extends CommentPlace {
  id: string;
  range: Range | null;
}
interface State {
  marked: Marked[];
  /** The one that is open. */
  open: string | null;
  shown: DecorationSet;
}
type Change = { comments: NotebookComment[] } | { open: string | null };

const key = new PluginKey<State>("comments");

const marks = (doc: DocNode, { marked, open }: Pick<State, "marked" | "open">) =>
  DecorationSet.create(
    doc,
    marked.flatMap(({ id, range }) => (range ? [Decoration.inline(range.from, range.to, { class: id === open ? "nbCommented now" : "nbCommented" })] : [])),
  );

function placed(doc: DocNode, marked: Marked[]): Marked[] {
  const lost = marked.filter(({ range }) => !range);
  const found = findPlaces(doc, lost);
  return marked.map((each) => (each.range ? each : { ...each, range: found[lost.indexOf(each)] }));
}

function next(doc: DocNode, now: State, change: Change): State {
  const state =
    "open" in change
      ? { ...now, open: change.open }
      : {
          open: now.open,
          marked: placed(
            doc,
            threadsOf(change.comments)
              .filter(({ first }) => !first.resolved_at)
              .map(({ first: { id, quote, before, after } }) => ({ id, quote, before, after, range: now.marked.find((each) => each.id === id)?.range ?? null })),
          ),
        };
  return { ...state, shown: marks(doc, state) };
}

/** Shows these comments in the writing, without those that are resolved. */
export const showComments = (editor: Editor, comments: NotebookComment[]) => editor.view.dispatch(editor.state.tr.setMeta(key, { comments } satisfies Change));
/** Marks the words of the thread that is open. */
export const markOpen = (editor: Editor, open: string | null) => {
  if (key.getState(editor.state)?.open !== open) editor.view.dispatch(editor.state.tr.setMeta(key, { open } satisfies Change));
};

export const rangeOf = (state: EditorState, id: string): Range | null => key.getState(state)?.marked.find((each) => each.id === id)?.range ?? null;

/** The thread on the words at this place, the one on the fewest words where there are several. */
export function threadAt(state: EditorState, pos: number): string | null {
  const here = (key.getState(state)?.marked ?? []).filter(({ range }) => range && range.from <= pos && pos <= range.to);
  const size = ({ range }: Marked) => range!.to - range!.from;
  return here.sort((a, b) => size(a) - size(b))[0]?.id ?? null;
}

/** The threads whose words were changed since, so that they could not be found by the old ones. */
export function movedComments(state: EditorState): Array<{ id: string; place: CommentPlace }> {
  const there = (key.getState(state)?.marked ?? []).filter(({ range }) => range);
  const found = findPlaces(state.doc, there);
  return there.flatMap(({ id, range }, index) => {
    const now = found[index];
    if (now && now.from === range!.from && now.to === range!.to) return [];
    const place = placeAt(state.doc, range!);
    return place ? [{ id, place }] : [];
  });
}

export const Comments = Extension.create<{ onOpen: (id: string, byKey: boolean) => void; onComment: (place: CommentPlace | null) => void }>({
  name: "comments",
  addOptions: () => ({ onOpen: () => undefined, onComment: () => undefined }),
  addKeyboardShortcuts() {
    return {
      "Mod-Alt-m": ({ editor }) => {
        const { empty, from } = editor.state.selection;
        const thread = empty ? threadAt(editor.state, from) : null;
        if (thread) this.options.onOpen(thread, true);
        else this.options.onComment(placeAt(editor.state.doc, editor.state.selection));
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const { onOpen } = this.options;
    return [
      new Plugin<State>({
        key,
        state: {
          init: () => ({ marked: [], open: null, shown: DecorationSet.empty }),
          apply(tr, now) {
            let state = now;
            if (tr.docChanged && now.marked.length) {
              const marked = now.marked.map((each) => {
                if (!each.range) return each;
                const from = tr.mapping.map(each.range.from, 1);
                const to = tr.mapping.map(each.range.to, -1);
                return { ...each, range: from < to ? { from, to } : null };
              });
              // Looked for again only when one was just lost: cut words may have been put elsewhere.
              const lost = marked.some(({ range }, index) => !range && now.marked[index].range);
              state = { ...now, marked: lost ? placed(tr.doc, marked) : marked };
              state = { ...state, shown: marks(tr.doc, state) };
            }
            const change = tr.getMeta(key) as Change | undefined;
            return change ? next(tr.doc, state, change) : state;
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.shown,
          handleClick(view, pos, event) {
            if (event.shiftKey || event.metaKey || event.ctrlKey || !(event.target as Element).closest(".nbCommented") || (event.target as Element).closest(".nbCitation, .nbFootnote, .nbOwnRef, a")) return false;
            const thread = threadAt(view.state, pos);
            if (thread) onOpen(thread, false);
            return false;
          },
        },
      }),
    ];
  },
});
