"use client";

import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

import { find, findNext, findState, replaceAll, replaceOne, stopFinding } from "@/lib/notebook-find";

import { ChevronDown, ChevronUp, Close } from "./icons";

/** Find and replace, under the toolbar while it is open. */
export function FindBar({ editor, words: asked = "", onElsewhere, onClose }: { editor: Editor; /** What to look for, if not the selected words. */ words?: string; onElsewhere: (words: string) => void; onClose: () => void }) {
  // It starts with the selected words, from where the writer is.
  const [start] = useState(() => {
    const { selection, doc } = editor.state;
    const words = doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
    return { words: asked || (/[\n\ufffc]/.test(words) || words.length > 100 ? "" : words), from: selection.from };
  });
  const [query, setQuery] = useState(start.words);
  const [words, setWords] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [said, setSaid] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const { count, at, fixed, left } = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { found, at } = findState(editor.state);
      return { count: found.length, at, fixed: !!found[at]?.fixed, left: found.filter((each) => !each.fixed).length };
    },
  });

  const opened = useRef(false);
  useEffect(() => {
    find(editor, query, matchCase, opened.current ? undefined : start.from);
    opened.current = true;
  }, [editor, query, matchCase, start]);
  useEffect(() => {
    box.current?.select();
    // Asked for again while it is open: back to the words to find.
    const element = editor.view.dom;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") box.current?.select();
    };
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("keydown", onKey);
      stopFinding(editor);
    };
  }, [editor]);

  function close() {
    onClose();
    editor.view.focus(); // at once: the next key belongs to the writing
  }
  const result = said || (!query ? "" : count ? `${at + 1} of ${count}` : "Not found");
  return (
    <div
      className="nbFind"
      role="search"
      aria-label="Find and replace"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          box.current?.select();
        }
      }}
    >
      <div className="nbFindRow">
        <input
          ref={box}
          aria-label="Find"
          placeholder="Find"
          value={query}
          spellCheck={false}
          onChange={(event) => {
            setSaid("");
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            findNext(editor, event.shiftKey ? -1 : 1);
          }}
        />
        <span className="nbFindCount" role="status">
          {result}
        </span>
        <button type="button" className="iconButton small" aria-label="Previous" title="Previous (Shift+Enter)" disabled={!count} onClick={() => findNext(editor, -1)}>
          <ChevronUp />
        </button>
        <button type="button" className="iconButton small" aria-label="Next" title="Next (Enter)" disabled={!count} onClick={() => findNext(editor, 1)}>
          <ChevronDown />
        </button>
        <label className="nbFindCase">
          <input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} />
          Match case
        </label>
        <button type="button" className="textButton nbFindElsewhere" title="Look for it in your papers and other notebooks" onClick={() => onElsewhere(query)}>
          Papers and notebooks
        </button>
      </div>
      <div className="nbFindRow">
        <input
          aria-label="Replace with"
          placeholder="Replace with"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!fixed) replaceOne(editor, words);
          }}
        />
        <button
          type="button"
          className="button small"
          disabled={!count || fixed}
          title={fixed ? "Words quoted from a paper, and captions, are not replaced" : undefined}
          onClick={() => {
            setSaid("");
            replaceOne(editor, words);
            if (!findState(editor.state).found.length) box.current?.focus();
          }}
        >
          Replace
        </button>
        <button
          type="button"
          className="button small"
          disabled={!left}
          onClick={() => {
            const replaced = replaceAll(editor, words);
            setSaid(`${replaced} replaced`);
            box.current?.focus(); // this button is about to be switched off
          }}
        >
          Replace all
        </button>
      </div>
      <button type="button" className="iconButton small nbFindClose" aria-label="Close" title="Close (Esc)" onClick={close}>
        <Close />
      </button>
    </div>
  );
}
