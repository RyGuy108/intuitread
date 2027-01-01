"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const WIDTH = 340;
const ROOM = 170;

const textAt = (editor: Editor, at: number): string | null => {
  const node = at < editor.state.doc.content.size ? editor.state.doc.nodeAt(at) : null;
  return node?.type.name === "footnote" ? (node.attrs.text as string) : null;
};

/** The words of a footnote, written beside its number. One that is left empty goes away again. */
export function FootnoteEditor({ editor, at, onClose }: { editor: Editor; at: number; onClose: () => void }) {
  const [text, setText] = useState(() => textAt(editor, at) ?? "");
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // After the editor, which takes the focus a frame late when a menu puts the footnote in.
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const [place, setPlace] = useState<React.CSSProperties>({ visibility: "hidden" });
  const ended = useRef(false);

  useLayoutEffect(() => {
    const put = () => {
      if (textAt(editor, at) === null) return onClose();
      const mark = editor.view.coordsAtPos(at);
      const left = Math.max(8, Math.min(mark.left - 20, window.innerWidth - WIDTH - 8));
      setPlace(mark.bottom + ROOM > window.innerHeight && mark.top > ROOM ? { left, bottom: window.innerHeight - mark.top + 6 } : { left, top: mark.bottom + 6 });
    };
    put();
    window.addEventListener("scroll", put, true);
    window.addEventListener("resize", put);
    return () => {
      window.removeEventListener("scroll", put, true);
      window.removeEventListener("resize", put);
    };
  }, [editor, at, onClose]);

  function write(next: string) {
    setText(next);
    if (textAt(editor, at) !== null) editor.view.dispatch(editor.state.tr.setNodeAttribute(at, "text", next.trim()));
  }
  function end({ remove = false, back = false } = {}) {
    if (ended.current) return;
    ended.current = true;
    const now = textAt(editor, at);
    const gone = now !== null && (remove || !now);
    if (gone) editor.view.dispatch(editor.state.tr.delete(at, at + 1));
    if (back && now !== null) {
      editor.commands.setTextSelection(gone ? at : at + 1);
      editor.view.focus(); // at once: what is typed next belongs to the writing
    }
    onClose();
  }
  const leave = useRef(end);
  useEffect(() => {
    leave.current = end;
  });
  useEffect(() => {
    const onPress = (event: PointerEvent) => !box.current?.contains(event.target as Node) && leave.current();
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, []);

  return createPortal(
    <div ref={box} className="nbFootnoteBox" style={place} role="dialog" aria-label="Footnote">
      <textarea
        ref={field}
        aria-label="Footnote"
        placeholder="Write a footnote"
        rows={3}
        maxLength={4000}
        value={text}
        onFocus={(event) => event.target.setSelectionRange(text.length, text.length)}
        onChange={(event) => write(event.target.value.replace(/\s*\n\s*/g, " "))}
        onKeyDown={(event) => {
          if ((event.key !== "Enter" && event.key !== "Escape") || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          end({ back: true });
        }}
      />
      <div>
        <button type="button" className="textButton quiet" onClick={() => end({ remove: true, back: true })}>
          Delete
        </button>
        <button type="button" className="textButton" onClick={() => end({ back: true })}>
          Done
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** The footnotes at the end of the writing, once there are any. */
export function FootnoteList({ editor, onOpen }: { editor: Editor; onOpen: (at: number) => void }) {
  const notes = useEditorState({
    editor,
    selector: ({ editor }) => {
      const found: Array<{ at: number; text: string }> = [];
      editor.state.doc.descendants((node, at) => {
        if (node.type.name === "footnote") found.push({ at, text: node.attrs.text as string });
      });
      return found;
    },
  });
  if (!notes.length) return null;
  return (
    <section className="nbFootnotes" aria-label="Footnotes">
      <ol>
        {notes.map(({ at, text }) => (
          <li key={at}>
            <button type="button" title="Show it in the writing" onClick={() => onOpen(at)}>
              {text || "Empty footnote"}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
