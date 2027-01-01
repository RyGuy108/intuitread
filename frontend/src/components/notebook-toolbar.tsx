"use client";

import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";

import { evidenceAt, MOST_QUESTIONS } from "@/lib/notebook-evidence";

import { ChevronDown, LinkIcon, ListIcon, NumbersIcon, QuoteIcon, RedoIcon, Search, UndoIcon } from "./icons";
import { Menu } from "./menu";
import { INSERTS, startCiting, STYLES, type InsertTools } from "./notebook-insert";

interface ToolbarProps {
  editor: Editor;
  tools: InsertTools;
  onLink: () => void;
  onRelated: (text: string) => void;
  /** Looks up the open cells of the evidence table at this place. */
  onAnswers: (table: number) => void;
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

const questionsAt = (editor: Editor): number | null => {
  const found = evidenceAt(editor.state.doc, editor.state.selection.from);
  return found && (found.table.firstChild?.childCount ?? 1) - 1;
};

/** The key of what the line at the caret is. */
function styleAt(editor: Editor): string {
  const level = [1, 2, 3].find((each) => editor.isActive("heading", { level: each }));
  if (level) return `h${level}`;
  const names = { codeBlock: "code", blockquote: "quote", bulletList: "bullets", orderedList: "numbers" };
  return Object.entries(names).find(([name]) => editor.isActive(name))?.[1] ?? "text";
}

/** One light row. The rest is under "/" and beside each line. */
export function Toolbar({ editor, tools, onLink, onRelated, onAnswers }: ToolbarProps) {
  const now = useEditorState({
    editor,
    selector: ({ editor }) => ({
      style: styleAt(editor),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      raised: editor.isActive("superscript"),
      lowered: editor.isActive("subscript"),
      code: editor.isActive("code"),
      undo: editor.can().undo(),
      redo: editor.can().redo(),
      bullets: editor.isActive("bulletList"),
      numbers: editor.isActive("orderedList"),
      link: editor.isActive("link"),
      table: editor.isActive("table"),
      // How many questions an evidence table has; null for any other table.
      questions: questionsAt(editor),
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
      <Menu
        label="Style of the line"
        title="Style of the line"
        buttonClassName="nbStyle"
        button={
          <>
            <span>{STYLES.find((each) => each.key === now.style)?.label}</span> <ChevronDown />
          </>
        }
        items={STYLES.map((each) => ({ label: each.label, checked: each.key === now.style, onSelect: () => each.run(editor, tools) }))}
      />
      <span className="barDivider" aria-hidden />
      {button("Bold", <b>B</b>, now.bold, () => chain().toggleBold().run(), `Bold (${keys}B)`)}
      {button("Italic", <i>I</i>, now.italic, () => chain().toggleItalic().run(), `Italic (${keys}I)`)}
      {button("Underline", <u>U</u>, now.underline, () => chain().toggleUnderline().run(), `Underline (${keys}U)`)}
      <Menu
        label="More formatting"
        title="More formatting"
        buttonClassName="iconButton small nbMoreFormats"
        button={<ChevronDown />}
        items={[
          { label: "Strikethrough", checked: now.strike, onSelect: () => chain().toggleStrike().run() },
          { label: "Superscript", checked: now.raised, onSelect: () => chain().unsetSubscript().toggleSuperscript().run() },
          { label: "Subscript", checked: now.lowered, onSelect: () => chain().unsetSuperscript().toggleSubscript().run() },
          { label: "Code", checked: now.code, onSelect: () => chain().toggleCode().run() },
          "divider",
          {
            label: "Find related thoughts",
            hint: "Your notes that go with the selected words",
            icon: <Search />,
            disabled: !now.selected,
            onSelect: () => {
              const { from, to } = editor.state.selection;
              onRelated(editor.state.doc.textBetween(from, to, " ", " ").trim());
            },
          },
        ]}
      />
      <span className="barDivider" aria-hidden />
      {button("Link", <LinkIcon />, now.link, onLink)}
      <span className="barDivider" aria-hidden />
      {button("Bulleted list", <ListIcon />, now.bullets, () => chain().toggleBulletList().run())}
      {button("Numbered list", <NumbersIcon />, now.numbers, () => chain().toggleOrderedList().run())}
      <span className="barDivider" aria-hidden />
      <Menu
        label="Insert"
        title="Insert an equation, a table or a picture. You can also type /."
        buttonClassName="nbStyle"
        button={
          <>
            <span>Insert</span> <ChevronDown />
          </>
        }
        items={INSERTS.map((each) => ({ label: each.label, hint: each.hint, icon: each.icon, onSelect: () => each.run(editor, tools) }))}
      />
      {button("Cite a source", <b className="nbLetter">@</b>, undefined, () => startCiting(editor), "Cite a paper, figure or outside source. You can also type @.")}
      {button("Find a source", <QuoteIcon />, undefined, tools.onSource, "Find a passage in your papers to cite for the sentence you select, or the one you are in")}
      {now.table && (
        <Menu
          label="Table"
          buttonClassName="nbStyle"
          button={
            <>
              <span>Table</span> <ChevronDown />
            </>
          }
          items={[
            ...(now.questions === null
              ? []
              : [{ label: "Find answers…", hint: "In the papers, for the empty cells", icon: <Search />, onSelect: () => onAnswers(evidenceAt(editor.state.doc, editor.state.selection.from)!.at) }, "divider" as const]),
            { label: "Add a row below", onSelect: () => chain().addRowAfter().run() },
            { label: "Add a column to the right", disabled: (now.questions ?? 0) >= MOST_QUESTIONS, onSelect: () => chain().addColumnAfter().run() },
            { label: "Delete this row", onSelect: () => chain().deleteRow().run() },
            { label: "Delete this column", onSelect: () => chain().deleteColumn().run() },
            "divider",
            { label: now.caption === null ? "Add a caption" : "Edit the caption", onSelect: writeCaption },
            "divider",
            { label: "Delete the table", danger: true, onSelect: () => chain().deleteTable().run() },
          ]}
        />
      )}
    </div>
  );
}
