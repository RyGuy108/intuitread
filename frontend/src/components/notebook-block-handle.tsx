"use client";

import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useEffect, useRef, useState } from "react";

import { blockAt, carryBlock, letGoOfBlock, moveBlock } from "@/lib/notebook-edit";

import { ArrowDown, ArrowUp, Copy, Grip, Plus, Trash } from "./icons";
import { Menu } from "./menu";
import { STYLES } from "./notebook-insert";

/** Beside the line under the pointer: "+" to add something after it, and a handle to move or change it. */
export function BlockHandle({ editor, scroller }: { editor: Editor; scroller: React.RefObject<HTMLElement | null> }) {
  const [at, setAt] = useState<{ pos: number; top: number; left: number } | null>(null);
  const handle = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = scroller.current;
    if (!view) return;
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // It stays while its menu is open or the pointer is on it.
        if (editor.isDestroyed || handle.current?.matches(":hover, :has([aria-expanded=true])")) return;
        const block = blockAt(editor, event.clientY);
        if (!block) return;
        const inside = view.getBoundingClientRect();
        const box = block.element.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(block.element).lineHeight) || 24;
        const item = block.element.tagName === "LI" ? 22 : 0;
        setAt({ pos: block.pos, top: box.top - inside.top + view.scrollTop + Math.max(0, (Math.min(line, box.height) - 24) / 2), left: box.left - inside.left - item });
      });
    };
    const hide = () => setAt(null);
    view.addEventListener("pointermove", onMove);
    view.addEventListener("pointerleave", hide);
    // What was measured is somewhere else after a change.
    editor.on("update", hide);
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener("pointermove", onMove);
      view.removeEventListener("pointerleave", hide);
      editor.off("update", hide);
    };
  }, [editor, scroller]);
  if (!at) return null;
  const node = editor.state.doc.nodeAt(at.pos);
  if (!node) return null;
  const { pos } = at;
  const end = pos + node.nodeSize;
  const changes = node.isTextblock || ["bulletList", "orderedList", "listItem", "taskList", "taskItem", "blockquote"].includes(node.type.name);

  function add() {
    if (!node) return;
    if (node.type.name === "paragraph" && !node.content.size) {
      editor.chain().focus().setTextSelection(pos + 1).insertContent("/").run();
      return;
    }
    // After the whole list, for an item in one.
    const after = editor.state.doc.resolve(pos).depth ? editor.state.doc.resolve(pos).after(1) : end;
    editor.chain().focus().insertContentAt(after, { type: "paragraph", content: [{ type: "text", text: "/" }] }).setTextSelection(after + 2).scrollIntoView().run();
  }
  const select = () => {
    const { doc, tr } = editor.state;
    editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(pos + 1), doc.resolve(end - 1))));
  };
  return (
    <div ref={handle} className="nbHandle" style={{ top: at.top, left: at.left }} contentEditable={false}>
      <button type="button" className="iconButton small" aria-label="Add something below" title="Add something below" onMouseDown={(event) => event.preventDefault()} onClick={add}>
        <Plus />
      </button>
      <span
        draggable
        onDragStart={(event) => {
          const element = editor.view.nodeDOM(pos);
          if (element instanceof HTMLElement) carryBlock(editor, pos, event.dataTransfer, element);
        }}
        onDragEnd={() => {
          letGoOfBlock(editor);
          setAt(null);
        }}
      >
        <Menu
          label="Move or change this"
          title="Drag to move it. Click for more."
          buttonClassName="iconButton small"
          button={<Grip />}
          items={[
            ...(changes
              ? [
                  ...STYLES.map((style) => ({
                    label: style.label,
                    icon: style.icon,
                    onSelect: () => {
                      select();
                      style.run(editor, { onMath: () => undefined, onPicture: () => undefined, onSource: () => undefined, onFootnote: () => undefined, onEvidence: () => undefined, onSymbols: () => undefined, onPaperOutline: () => undefined });
                    },
                  })),
                  "divider" as const,
                ]
              : []),
            { label: "Move up", icon: <ArrowUp />, onSelect: () => void moveBlock(editor, pos, -1) },
            { label: "Move down", icon: <ArrowDown />, onSelect: () => void moveBlock(editor, pos, 1) },
            { label: "Duplicate", icon: <Copy />, onSelect: () => editor.chain().focus().insertContentAt(end, node.toJSON()).run() },
            {
              label: "Delete",
              icon: <Trash />,
              danger: true,
              onSelect: () => {
                editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
                editor.chain().focus().deleteSelection().run();
              },
            },
          ]}
        />
      </span>
    </div>
  );
}
