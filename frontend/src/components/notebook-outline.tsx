"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useRef, useState } from "react";

import { outlineOf, sectionAt, type Heading } from "@/lib/notebook-outline";

import { Close } from "./icons";

const REREAD_MS = 200;
/** How far below the top of the view a heading comes to stand. */
const GAP = 20;

/** The section at the top of what is on screen. */
function sectionShown(editor: Editor, view: HTMLElement | null): number {
  if (!view || editor.isDestroyed) return -1;
  const top = view.getBoundingClientRect().top;
  const tops = outlineOf(editor.state.doc).map(({ pos }) => {
    const element = editor.view.nodeDOM(pos);
    return element instanceof HTMLElement ? element.getBoundingClientRect().top - top : Infinity;
  });
  return sectionAt(tops, GAP + 30);
}

interface OutlineProps {
  editor: Editor;
  scroller: React.RefObject<HTMLDivElement | null>;
  hasReferences: boolean;
  referencesId: string;
  onClose: () => void;
}

/** The headings of the notebook, to see how it is built and to go to a part of it. */
export function Outline({ editor, scroller, hasReferences, referencesId, onClose }: OutlineProps) {
  const [headings, setHeadings] = useState<Heading[]>(() => outlineOf(editor.state.doc));
  const [at, setAt] = useState(-1);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onUpdate = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      timer ??= setTimeout(() => {
        timer = null;
        if (editor.isDestroyed) return;
        setHeadings(outlineOf(editor.state.doc));
        setAt(sectionShown(editor, scroller.current));
      }, REREAD_MS);
    };
    editor.on("transaction", onUpdate);
    return () => {
      editor.off("transaction", onUpdate);
      if (timer) clearTimeout(timer);
    };
  }, [editor, scroller]);

  useEffect(() => {
    const view = scroller.current;
    const mark = () => setAt(sectionShown(editor, view));
    let frame = requestAnimationFrame(mark);
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(mark);
    };
    view?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      view?.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [editor, scroller]);

  function goTo(element: Element | null) {
    const view = scroller.current;
    if (!view || !element) return;
    view.scrollBy({ top: element.getBoundingClientRect().top - view.getBoundingClientRect().top - GAP, behavior: "instant" });
    // Where it covers the writing it has done its work.
    if (panel.current && getComputedStyle(panel.current).position === "absolute") onClose();
  }

  return (
    <nav ref={panel} className="nbOutline" aria-label="Outline">
      <header>
        <h2>Outline</h2>
        <button type="button" className="iconButton small" aria-label="Hide the outline" title="Hide the outline" onClick={onClose}>
          <Close />
        </button>
      </header>
      {headings.length || hasReferences ? (
        <ul>
          {headings.map(({ text, depth }, index) => (
            <li key={index}>
              <button
                type="button"
                style={{ paddingLeft: 10 + depth * 14 }}
                aria-current={index === at ? "location" : undefined}
                onClick={() => {
                  // Read again: what was written a moment ago may have moved it.
                  const heading = outlineOf(editor.state.doc)[index];
                  if (!heading) return;
                  editor.chain().setTextSelection(heading.pos + editor.state.doc.nodeAt(heading.pos)!.nodeSize - 1).run();
                  editor.view.dom.focus({ preventScroll: true });
                  const element = editor.view.nodeDOM(heading.pos);
                  goTo(element instanceof Element ? element : null);
                }}
              >
                {text}
              </button>
            </li>
          ))}
          {hasReferences && (
            <li>
              <button type="button" style={{ paddingLeft: 10 }} onClick={() => goTo(document.getElementById(referencesId))}>
                References
              </button>
            </li>
          )}
        </ul>
      ) : (
        <p className="hint">Headings you add to the notebook are listed here.</p>
      )}
    </nav>
  );
}
