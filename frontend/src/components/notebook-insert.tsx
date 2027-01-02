"use client";

import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { STATEMENT_KINDS, STATEMENTS } from "@/lib/notebook-statements";
import { insertOutline, openSlash } from "@/lib/notebook-edit";

import { ChecklistIcon, LineIcon, CodeIcon, PageIcon, ListIcon, NotebookIcon, NumbersIcon, OutlineIcon, PictureIcon, QuoteIcon, TableIcon } from "./icons";

/** What takes more than the editor itself: a file to pick, or an equation to write. */
export interface InsertTools {
  onPicture: () => void;
  onMath: () => void;
  /** Looks for a source for the sentence at the caret. */
  onSource: () => void;
  onFootnote: () => void;
  onEvidence: () => void;
  onSymbols: () => void;
  /** The headings of a kind of paper. */
  onPaperOutline: () => void;
}

export interface Insert {
  key: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  /** Other words it is found by. */
  words: string;
  run: (editor: Editor, tools: InsertTools) => void;
}

const letter = (text: string) => <b className="nbLetter">{text}</b>;

/** What a line can be. */
export const STYLES: Insert[] = [
  { key: "text", label: "Normal text", icon: letter("T"), words: "paragraph plain", run: (editor) => editor.chain().focus().clearNodes().run() },
  ...([1, 2, 3] as const).map((level) => ({
    key: `h${level}`,
    label: `Heading ${level}`,
    icon: letter(`H${level}`),
    words: `h${level} title section`,
    run: (editor: Editor) => void editor.chain().focus().clearNodes().setHeading({ level }).run(),
  })),
  { key: "bullets", label: "Bulleted list", icon: <ListIcon />, words: "points unordered", run: (editor) => editor.chain().focus().clearNodes().toggleBulletList().run() },
  { key: "numbers", label: "Numbered list", icon: <NumbersIcon />, words: "ordered", run: (editor) => editor.chain().focus().clearNodes().toggleOrderedList().run() },
  { key: "checklist", label: "Checklist", hint: "Or type [ ] and a space", icon: <ChecklistIcon />, words: "todo tasks boxes", run: (editor) => editor.chain().focus().clearNodes().toggleTaskList().run() },
  { key: "quote", label: "Quotation", icon: <QuoteIcon />, words: "blockquote", run: (editor) => editor.chain().focus().clearNodes().setBlockquote().run() },
  { key: "code", label: "Code block", icon: <CodeIcon />, words: "program", run: (editor) => editor.chain().focus().clearNodes().setCodeBlock().run() },
];

/** What is put into the writing. */
export const INSERTS: Insert[] = [
  { key: "equation", label: "Equation", hint: "Or type $x^2$", icon: letter("∑"), words: "math formula latex", run: (_editor, { onMath }) => onMath() },
  { key: "table", label: "Table", icon: <TableIcon />, words: "grid rows columns", run: (editor) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { key: "evidence", label: "Evidence table", hint: "What each paper says on your questions", icon: <TableIcon />, words: "table papers questions compare matrix synthesis", run: (_editor, { onEvidence }) => onEvidence() },
  { key: "argument", label: "Argument outline", hint: "A claim, and the notes for and against it", icon: <OutlineIcon />, words: "claim supports disagrees unsure debate reasons", run: insertOutline },
  { key: "picture", label: "Picture", hint: "Or paste one, or drag it in", icon: <PictureIcon />, words: "image photo figure upload", run: (_editor, { onPicture }) => onPicture() },
  { key: "paper", label: "Paper outline", hint: "The usual sections, to write in", icon: <OutlineIcon />, words: "template imrad sections structure thesis review proposal", run: (_editor, { onPaperOutline }) => onPaperOutline() },
  { key: "contents", label: "Table of contents", hint: "It follows your headings", icon: <ListIcon />, words: "toc headings index", run: (editor) => editor.chain().focus().insertContent([{ type: "contents" }, { type: "paragraph" }]).run() },
  { key: "statement", label: "Theorem or definition", hint: "Numbered. Also hypotheses, examples and proofs", icon: letter("§"), words: "statement numbered", run: (editor) => void editor.chain().focus().insertStatement("Theorem").run() },
  { key: "symbol", label: "Special character", hint: "± → α ≤ and others", icon: letter("Ω"), words: "symbols greek math arrows", run: (_editor, { onSymbols }) => onSymbols() },
  { key: "break", label: "Page break", icon: <PageIcon />, words: "new page", run: (editor) => editor.chain().focus().insertPageBreak().run() },
  { key: "line", label: "Dividing line", icon: <LineIcon />, words: "rule separator horizontal", run: (editor) => editor.chain().focus().setHorizontalRule().run() },
];

/** Starts citing where the caret is. */
export function startCiting(editor: Editor): void {
  const { from, $from } = editor.state.selection;
  const before = $from.parent.isTextblock ? editor.state.doc.textBetween($from.start(), from, "\n", "\ufffc").at(-1) : undefined;
  editor.chain().focus().insertContentAt(from, before && !/[\s(]/.test(before) ? " @" : "@").run();
}

const CITE: Insert = { key: "cite", label: "Cite a source", hint: "A paper, a figure in it, or an outside source", icon: letter("@"), words: "reference citation paper figure", run: startCiting };
const SOURCE: Insert = {
  key: "source",
  label: "Find a source",
  hint: "In your papers, for the sentence before it",
  icon: <QuoteIcon />,
  words: "evidence passage support citation",
  run: (_editor, { onSource }) => onSource(),
};
const LINK: Insert = { key: "link", label: "Link to a notebook", hint: "Or type [[", icon: <NotebookIcon />, words: "heading section wiki", run: (editor) => editor.chain().focus().insertContent("[[").run() };
const FOOTNOTE: Insert = { key: "footnote", label: "Footnote", icon: letter("¹"), words: "note endnote", run: (_editor, { onFootnote }) => onFootnote() };
const ALL = [...STYLES, ...INSERTS, FOOTNOTE, CITE, SOURCE, LINK];
/** Found by their names only, as they would make the list long. */
const list = (key: string, label: string, hint: string, words: string): Insert => ({ key, label, hint, icon: <ListIcon />, words, run: (editor) => void editor.chain().focus().insertContent([{ type: "contents", attrs: { of: key } }, { type: "paragraph" }]).run() });
export const LIST_INSERTS: Insert[] = [
  list("figures", "List of figures", "With their captions", "index pictures"),
  list("tables", "List of tables", "With their captions", "index"),
  list("abbreviations", "List of abbreviations", "Those you spelled out, as in “randomized controlled trial (RCT)”", "acronyms glossary index"),
];
const BY_NAME: Insert[] = [
  ...LIST_INSERTS,
  ...STATEMENT_KINDS.map((kind): Insert => ({ key: `statement ${kind}`, label: kind, icon: letter("§"), words: STATEMENTS[kind], run: (editor) => void editor.chain().focus().insertStatement(kind).run() })),
];

/** Those whose name has every word, or that go by one of them. */
export function findInserts(query: string): Insert[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const starts = (text: string, word: string) => text.toLowerCase().split(/\s+/).some((each) => each.startsWith(word));
  const found = (words.length ? [...ALL, ...BY_NAME] : ALL).filter((each) => words.every((word) => starts(each.label, word) || starts(each.words, word)));
  return found.sort((a, b) => Number(words.some((word) => starts(b.label, word))) - Number(words.some((word) => starts(a.label, word))));
}

/** Opens at "/": what the line can become, and what can be put in. */
export function SlashMenu({ editor, tools }: { editor: Editor; tools: InsertTools }) {
  const open = useEditorState({ editor, selector: ({ editor }) => (editor.isFocused ? openSlash(editor) : null) });
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (!open && dismissed !== null) setDismissed(null);
  const query = open?.query ?? "";
  const [active, setActive] = useState(0);
  const [asked, setAsked] = useState(query);
  if (asked !== query) {
    setAsked(query);
    setActive(0);
  }
  const found = useMemo(() => findInserts(query), [query]);
  const shown = open && open.from !== dismissed && found.length ? open : null;

  function choose(insert: Insert | undefined) {
    if (!insert || !shown) return;
    editor.chain().focus().deleteRange({ from: shown.from, to: shown.to }).run();
    insert.run(editor, tools);
  }
  const keys = useRef<(event: KeyboardEvent) => boolean>(() => false);
  useEffect(() => {
    keys.current = (event) => {
      if (!shown || event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
      if (event.key === "ArrowDown") setActive((active + 1) % found.length);
      else if (event.key === "ArrowUp") setActive((active - 1 + found.length) % found.length);
      else if (event.key === "Enter" || event.key === "Tab") choose(found[active]);
      else if (event.key === "Escape") setDismissed(shown.from);
      else return false;
      return true;
    };
  });
  useEffect(() => {
    const dom = editor.view.dom;
    // Before the editor's own keys, as in the list of sources.
    const onKey = (event: KeyboardEvent) => {
      if (!keys.current(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  }, [editor]);

  const list = useRef<HTMLDivElement>(null);
  const at = shown?.from;
  const [place, setPlace] = useState<React.CSSProperties>({});
  useLayoutEffect(() => {
    if (at === undefined) return;
    const caret = editor.view.coordsAtPos(at);
    const left = Math.max(8, Math.min(caret.left, window.innerWidth - 300));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the place on screen is only known once drawn
    setPlace(caret.bottom + 340 > window.innerHeight && caret.top > 340 ? { left, bottom: window.innerHeight - caret.top + 6 } : { left, top: caret.bottom + 6 });
  }, [editor, at]);
  useEffect(() => {
    list.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  if (!shown) return null;
  return createPortal(
    <div ref={list} className="nbCiteMenu nbSlash" style={place} role="listbox" aria-label="Add to the notebook" onMouseDown={(event) => event.preventDefault()}>
      {found.map((each, index) => (
        <button
          key={each.key}
          type="button"
          role="option"
          aria-selected={index === active}
          className={index === active ? "active" : ""}
          onMouseMove={() => index !== active && setActive(index)}
          onClick={() => choose(each)}
        >
          {each.icon}
          <span>{each.label}</span>
          {each.hint && <span className="hint">{each.hint}</span>}
        </button>
      ))}
    </div>,
    document.body,
  );
}
