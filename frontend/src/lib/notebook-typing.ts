/** Small helps while typing: curly quotes and dashes, copied formatting, and one paragraph at a time. */
import { Extension, textInputRule, type Editor } from "@tiptap/core";
import type { Mark as DocMark } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

// Kept in this browser --------------------------------------------------------

function keptChoice(name: string, usual: boolean) {
  const listeners = new Set<() => void>();
  const read = () => {
    try {
      const held = window.localStorage.getItem(name);
      return held === null ? usual : held === "1";
    } catch {
      return usual; // storage is blocked
    }
  };
  return {
    read,
    usual: () => usual,
    set(on: boolean) {
      try {
        window.localStorage.setItem(name, on ? "1" : "0");
      } catch {
        // storage is blocked
      }
      for (const each of listeners) each();
    },
    follow(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export const curlyQuotes = keptChoice("intuitread.notebook.curly", true);

// Quotes and dashes -------------------------------------------------------------

/** Each with what it becomes. The last group is what is replaced. */
export const TYPED: Array<[find: RegExp, becomes: string]> = [
  [/(?:^|[\s([{<\u2014\u2018\ufffc/])(")$/, "“"],
  [/(")$/, "”"],
  [/(?:^|[\s([{<\u2014\u201c\ufffc/])(')$/, "‘"],
  [/(')$/, "’"],
  // Not at the start of a line, where three are a dividing line.
  [/[^\s-]\s?(–-)$/, "—"],
  [/[^\s-]\s?(--)$/, "–"],
  [/(\.\.\.)$/, "…"],
];

// Copied formatting ---------------------------------------------------------------

interface Copied {
  marks: DocMark[];
  /** Null for a line that is not a paragraph or heading. */
  line: { type: string; attrs: Record<string, unknown> } | null;
}
const LOOKS = ["bold", "italic", "underline", "strike", "superscript", "subscript", "code", "ink", "marker"];
let copied: Copied | null = null;
export const hasCopiedFormat = () => copied !== null;

export function copyFormat({ state }: Editor): boolean {
  const { $from, empty, from, to } = state.selection;
  let marks: readonly DocMark[] = state.storedMarks ?? $from.marks();
  if (!empty) {
    let first: readonly DocMark[] | null = null;
    state.doc.nodesBetween(from, to, (node) => void (node.isText && (first ??= node.marks)));
    marks = first ?? marks;
  }
  const { type, attrs } = $from.parent;
  copied = {
    marks: marks.filter((mark) => LOOKS.includes(mark.type.name)),
    line: type.name === "paragraph" || type.name === "heading" ? { type: type.name, attrs: { align: attrs.align, indent: attrs.indent, ...(type.name === "heading" ? { level: attrs.level } : {}) } } : null,
  };
  return true;
}

/** On selected words their looks. The line takes its looks too when all of it is selected, or none. */
export function pasteFormat(editor: Editor): boolean {
  if (!copied) return false;
  const { marks, line } = copied;
  const { state } = editor;
  const { schema } = state;
  const { from, to, empty, $from, $to } = state.selection;
  const tr = state.tr;
  const names = (wanted: DocMark) => schema.marks[wanted.type.name].create(wanted.attrs);
  const whole = empty || ($from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size) || !$from.sameParent($to);
  if (empty) tr.setStoredMarks([...(state.storedMarks ?? $from.marks()).filter((mark) => !LOOKS.includes(mark.type.name)), ...marks.map(names)]);
  else {
    for (const name of LOOKS) tr.removeMark(from, to, schema.marks[name]);
    for (const mark of marks) tr.addMark(from, to, names(mark));
  }
  if (whole && line)
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name !== "paragraph" && node.type.name !== "heading") return;
      const $pos = state.doc.resolve(pos);
      // The first line of a list's item, say, can't be a heading.
      const fits = $pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, schema.nodes[line.type]);
      const { align, indent, level } = line.attrs;
      tr.setNodeMarkup(pos, fits ? schema.nodes[line.type] : undefined, { ...node.attrs, align, indent, ...(fits && level ? { level } : {}) });
    });
  const stored = tr.storedMarks;
  editor.view.dispatch(empty && stored ? tr.setStoredMarks(stored) : tr);
  return true;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    typing: {
      /** Only the paragraph at the caret is in full color. */
      setFocusing: (on: boolean) => ReturnType;
    };
  }
}

const focusing = new PluginKey<boolean>("focusing");

export const Typing = Extension.create({
  name: "typing",
  addCommands() {
    return {
      setFocusing:
        (on) =>
        ({ tr, dispatch }) => {
          dispatch?.(tr.setMeta(focusing, on).setMeta("addToHistory", false));
          return true;
        },
    };
  },
  addKeyboardShortcuts() {
    const { editor } = this;
    return { "Mod-Alt-c": () => copyFormat(editor), "Mod-Alt-v": () => pasteFormat(editor) };
  },
  addInputRules: () =>
    TYPED.map(([find, becomes]) =>
      textInputRule({
        find: (text) => {
          const match = curlyQuotes.read() ? find.exec(text) : null;
          return match && { index: match.index, text: match[0], replaceWith: match[1] };
        },
        replace: becomes,
      }),
    ),
  addProseMirrorPlugins: () => [
    new Plugin<boolean>({
      key: focusing,
      state: { init: () => false, apply: (tr, now) => (tr.getMeta(focusing) as boolean | undefined) ?? now },
      props: {
        attributes: (state): Record<string, string> => (focusing.getState(state) ? { class: "nbFocusing" } : {}),
        decorations(state) {
          if (!focusing.getState(state) || !state.selection.$from.depth) return null;
          const { $from, $to } = state.selection;
          const shown: Decoration[] = [];
          state.doc.forEach((node, pos) => void (pos < $to.pos && pos + node.nodeSize > $from.pos && shown.push(Decoration.node(pos, pos + node.nodeSize, { class: "nbNow" }))));
          return DecorationSet.create(state.doc, shown);
        },
      },
    }),
  ],
});
