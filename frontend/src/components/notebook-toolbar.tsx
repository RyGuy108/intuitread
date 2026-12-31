"use client";

import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useRef } from "react";

import { PICTURE_TYPES } from "@/lib/notebook-images";

import { ChevronDown, FindIcon, LinkIcon, ListIcon, NumbersIcon, PictureIcon, QuoteIcon, RedoIcon, Search, TableIcon, UndoIcon } from "./icons";
import { Menu } from "./menu";

const BLOCKS = [
  { value: "0", label: "Text" },
  { value: "1", label: "Heading 1" },
  { value: "2", label: "Heading 2" },
  { value: "3", label: "Heading 3" },
];

interface ToolbarProps {
  editor: Editor;
  onMath: () => void;
  onLink: () => void;
  onRelated: (text: string) => void;
  onPictures: (files: File[]) => void;
  finding: boolean;
  onFind: () => void;
}

/** The table the caret is in, and where it stands. */
function tableAt(editor: Editor): { pos: number; caption: string | null } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "table") return { pos: $from.before(depth), caption: node.attrs.caption as string | null };
  }
  return null;
}

export function Toolbar({ editor, onMath, onLink, onRelated, onPictures, finding, onFind }: ToolbarProps) {
  const picker = useRef<HTMLInputElement>(null);
  const now = useEditorState({
    editor,
    selector: ({ editor }) => ({
      block: String([1, 2, 3].find((level) => editor.isActive("heading", { level })) ?? 0),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      raised: editor.isActive("superscript"),
      lowered: editor.isActive("subscript"),
      code: editor.isActive("code"),
      codeBlock: editor.isActive("codeBlock"),
      undo: editor.can().undo(),
      redo: editor.can().redo(),
      bullets: editor.isActive("bulletList"),
      numbers: editor.isActive("orderedList"),
      quote: editor.isActive("blockquote"),
      link: editor.isActive("link"),
      table: editor.isActive("table"),
      caption: tableAt(editor)?.caption ?? null,
      selected: !editor.state.selection.empty && /\p{L}{2}/u.test(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, " ")),
    }),
  });
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const keys = mac ? "⌘" : "Ctrl+";
  const button = (label: string, icon: React.ReactNode, on: boolean | undefined, run: () => void, title = label, disabled = false) => (
    <button type="button" className={`iconButton small ${on ? "on" : ""}`} aria-label={label} aria-pressed={on} title={title} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={run}>
      {icon}
    </button>
  );
  const chain = () => editor.chain().focus();
  function writeCaption() {
    const table = tableAt(editor);
    if (!table) return;
    if (table.caption === null) editor.view.dispatch(editor.state.tr.setNodeAttribute(table.pos, "caption", ""));
    const drawn = editor.view.nodeDOM(table.pos);
    // The menu gives the keyboard back when it closes, and the caption takes it after that.
    setTimeout(() => drawn instanceof HTMLElement && drawn.querySelector<HTMLTextAreaElement>(".nbTableCaption")?.focus(), 0);
  }
  return (
    <div className="nbToolbar" role="toolbar" aria-label="Formatting">
      {button("Undo", <UndoIcon />, undefined, () => chain().undo().run(), `Undo (${keys}Z)`, !now.undo)}
      {button("Redo", <RedoIcon />, undefined, () => chain().redo().run(), `Redo (${mac ? "⇧⌘Z" : "Ctrl+Y"})`, !now.redo)}
      <span className="barDivider" aria-hidden />
      <select
        aria-label="Paragraph style"
        value={now.block}
        onChange={(event) => {
          const level = Number(event.target.value);
          if (level) chain().setHeading({ level: level as 1 | 2 | 3 }).run();
          else chain().setParagraph().run();
        }}
      >
        {BLOCKS.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <span className="barDivider" aria-hidden />
      {button("Bold", <b>B</b>, now.bold, () => chain().toggleBold().run(), `Bold (${keys}B)`)}
      {button("Italic", <i>I</i>, now.italic, () => chain().toggleItalic().run(), `Italic (${keys}I)`)}
      {button("Underline", <u>U</u>, now.underline, () => chain().toggleUnderline().run(), `Underline (${keys}U)`)}
      <Menu
        label="More formatting"
        title="More formatting"
        buttonClassName="barButton"
        button={
          <>
            <span>More</span> <ChevronDown />
          </>
        }
        items={[
          { label: "Strikethrough", checked: now.strike, onSelect: () => chain().toggleStrike().run() },
          { label: "Superscript", checked: now.raised, onSelect: () => chain().unsetSubscript().toggleSuperscript().run() },
          { label: "Subscript", checked: now.lowered, onSelect: () => chain().unsetSuperscript().toggleSubscript().run() },
          { label: "Code", checked: now.code, onSelect: () => chain().toggleCode().run() },
          "divider",
          { label: "Quotation", checked: now.quote, onSelect: () => chain().toggleBlockquote().run() },
          { label: "Code block", checked: now.codeBlock, onSelect: () => chain().toggleCodeBlock().run() },
          { label: "Dividing line", checked: false, onSelect: () => chain().setHorizontalRule().run() },
        ]}
      />
      {button("Link", <LinkIcon />, now.link, onLink)}
      <span className="barDivider" aria-hidden />
      {button("Bulleted list", <ListIcon />, now.bullets, () => chain().toggleBulletList().run())}
      {button("Numbered list", <NumbersIcon />, now.numbers, () => chain().toggleOrderedList().run())}
      {button("Table", <TableIcon />, now.table, () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), "Insert a table")}
      {button("Picture", <PictureIcon />, undefined, () => picker.current?.click(), "Add a picture. You can also paste one, or drag it in.")}
      <input
        ref={picker}
        type="file"
        accept={PICTURE_TYPES.join(",")}
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) onPictures(files);
        }}
      />
      <button type="button" className="barButton" onMouseDown={(event) => event.preventDefault()} onClick={onMath} title="Insert an equation. You can also type $x^2$.">
        <span className="nbSigma" aria-hidden>
          ∑
        </span>
        <span>Equation</span>
      </button>
      <span className="barDivider" aria-hidden />
      <button
        type="button"
        className="barButton"
        onMouseDown={(event) => event.preventDefault()}
        title="Cite a paper, figure or outside source. You can also type @."
        onClick={() => {
          const { from, $from } = editor.state.selection;
          const before = $from.parent.isTextblock ? editor.state.doc.textBetween($from.start(), from, "\n", "\ufffc").at(-1) : undefined;
          chain().insertContentAt(from, before && !/[\s(]/.test(before) ? " @" : "@").run();
        }}
      >
        <QuoteIcon />
        <span>Cite</span>
      </button>
      <button
        type="button"
        className="barButton"
        disabled={!now.selected}
        onMouseDown={(event) => event.preventDefault()}
        title={now.selected ? "Find your notes that go with the selected words" : "Select some words first"}
        onClick={() => {
          const { from, to } = editor.state.selection;
          onRelated(editor.state.doc.textBetween(from, to, " ", " ").trim());
        }}
      >
        <Search />
        <span>Find related thoughts</span>
      </button>
      {now.table && (
        <Menu
          label="Table"
          buttonClassName="barButton"
          button={<span>Change table</span>}
          items={[
            { label: "Add a row below", onSelect: () => chain().addRowAfter().run() },
            { label: "Add a column to the right", onSelect: () => chain().addColumnAfter().run() },
            { label: "Delete this row", onSelect: () => chain().deleteRow().run() },
            { label: "Delete this column", onSelect: () => chain().deleteColumn().run() },
            "divider",
            { label: now.caption === null ? "Add a caption" : "Edit the caption", onSelect: writeCaption },
            "divider",
            { label: "Delete the table", danger: true, onSelect: () => chain().deleteTable().run() },
          ]}
        />
      )}
      {button("Find and replace", <FindIcon />, finding, onFind, `Find and replace (${keys}F)`)}
    </div>
  );
}
