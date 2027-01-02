"use client";

import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";

import { changeAt, changesIn, isSuggesting, settle } from "@/lib/notebook-suggest";

import { ChevronDown, ChevronUp } from "./icons";

/** Over the writing while edits are suggested, or as long as some are left to decide on. */
export function ReviewBar({ editor, onStop }: { editor: Editor; onStop: () => void }) {
  const { on, changes, at } = useEditorState({
    editor,
    selector: ({ editor }) => {
      const changes = changesIn(editor.state.doc);
      return { on: isSuggesting(editor.state), changes, at: changeAt(changes, editor.state.selection.from) };
    },
  });
  if (!on && !changes.length) return null;

  function goTo(step: 1 | -1) {
    const { from } = editor.state.selection;
    const next = at >= 0 ? at + step : step > 0 ? changes.findIndex((each) => each.from > from) : changes.findLastIndex((each) => each.to < from);
    const change = changes[(next + changes.length) % changes.length] ?? changes[0];
    editor.chain().setTextSelection(change.from).scrollIntoView().focus().run();
  }
  function decide(accept: boolean) {
    settle(editor, [changes[at]], accept);
    const left = changesIn(editor.state.doc);
    // On to the next one, as long as there is one.
    const next = left.find((each) => each.from >= changes[at].from) ?? left[0];
    if (next) editor.chain().setTextSelection(next.from).scrollIntoView().run();
  }
  const keep = (event: React.MouseEvent) => event.preventDefault(); // the writing keeps the caret
  return (
    <div className="nbReview" role="region" aria-label="Suggested edits">
      <span role="status">
        {on ? "Suggesting" : "Suggested edits"}
        <span className="hint">{changes.length ? `${at >= 0 ? `${at + 1} of ` : ""}${changes.length} ${changes.length === 1 ? "change" : "changes"}` : "What you type and delete is marked"}</span>
      </span>
      {!!changes.length && (
        <>
          <button type="button" className="iconButton small" aria-label="Previous change" title="Previous change" onMouseDown={keep} onClick={() => goTo(-1)}>
            <ChevronUp />
          </button>
          <button type="button" className="iconButton small" aria-label="Next change" title="Next change" onMouseDown={keep} onClick={() => goTo(1)}>
            <ChevronDown />
          </button>
          <button type="button" className="button small" disabled={at < 0} onMouseDown={keep} onClick={() => decide(true)}>
            Accept
          </button>
          <button type="button" className="button small" disabled={at < 0} onMouseDown={keep} onClick={() => decide(false)}>
            Reject
          </button>
          <button type="button" className="textButton" onMouseDown={keep} onClick={() => settle(editor, changes, true)}>
            Accept all
          </button>
          <button type="button" className="textButton" onMouseDown={keep} onClick={() => settle(editor, changes, false)}>
            Reject all
          </button>
        </>
      )}
      {on && (
        <button type="button" className="textButton nbReviewStop" onMouseDown={keep} onClick={onStop}>
          Stop suggesting
        </button>
      )}
    </div>
  );
}
