"use client";

import type { Editor, JSONContent, NodeViewProps } from "@tiptap/react";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

import { addToOutline, ArgumentNode, setFolded, SIDE_ORDER, SIDES, turnIntoHeadings, type Side } from "@/lib/notebook-argument";
import { CLIP_TYPE, clipNodes, readClip } from "@/lib/notebook-clips";
import { libraryPapers } from "@/lib/notebook-store";

import { ChevronDown, ChevronRight } from "./icons";
import { BlockTools, useReadOnly } from "./notebook-nodes";

/** What the editor knows of a drag that started in it. `node` is there when something else is selected. */
type Dragged = Editor["view"]["dragging"] & { node?: { from: number; to: number } };

/** What is dragged within the notebook, and where from, if it can stand under a claim. */
function dragged(editor: Editor): { notes: JSONContent[]; cut?: { from: number; to: number } } | null {
  const { slice, move, node } = (editor.view.dragging as Dragged | null) ?? {};
  const notes = slice && !slice.openStart && !slice.openEnd ? ((slice.content.toJSON() as JSONContent[] | null) ?? []) : [];
  if (!notes.length || notes.some(({ type }) => type === "argument" || type === "text")) return null;
  const { from, to } = node ?? editor.state.selection;
  return { notes, cut: move ? { from, to } : undefined };
}

/** A claim with the notes on it. While a note is dragged over it, it asks which side the note is on. */
function ArgumentView({ node, editor, getPos, selected, deleteNode }: NodeViewProps) {
  const readOnly = useReadOnly();
  const box = useRef<HTMLDivElement>(null);
  const [carrying, setCarrying] = useState(false);
  const groups = node.childCount - 1;
  const folded = !!node.attrs.folded && !readOnly;

  useEffect(() => {
    const element = box.current;
    if (!element || readOnly) return;
    const takes = (event: DragEvent) => !!dragged(editor) || (!editor.view.dragging && !!event.dataTransfer?.types.includes(CLIP_TYPE));
    // Heard here before the editor does, which would put the note between two others.
    const onOver = (event: DragEvent) => {
      if (!takes(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer!.dropEffect = editor.view.dragging ? "move" : "copy";
      setCarrying(true);
    };
    const onLeave = (event: DragEvent) => !element.contains(event.relatedTarget as Node | null) && setCarrying(false);
    const stop = () => setCarrying(false);
    const onDrop = (event: DragEvent) => {
      setCarrying(false);
      if (!takes(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const pos = getPos();
      const side = (event.target as Element).closest<HTMLElement>("[data-take]")?.dataset.take as Side | undefined;
      const moved = dragged(editor);
      const clip = moved ? null : readClip(event.dataTransfer);
      if (pos !== undefined && side) {
        if (moved) addToOutline(editor, pos, side, moved.notes, { cut: moved.cut });
        else if (clip) addToOutline(editor, pos, side, clipNodes(clip, libraryPapers.now() ?? []));
      }
      editor.view.dragging = null;
      // Tiptap would still take out what it thinks is being moved.
      window.dispatchEvent(new Event("dragend"));
    };
    element.addEventListener("dragenter", onOver);
    element.addEventListener("dragover", onOver);
    element.addEventListener("dragleave", onLeave);
    element.addEventListener("drop", onDrop);
    window.addEventListener("dragend", stop);
    return () => {
      element.removeEventListener("dragenter", onOver);
      element.removeEventListener("dragover", onOver);
      element.removeEventListener("dragleave", onLeave);
      element.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", stop);
    };
  }, [editor, getPos, readOnly]);

  const at = (run: (pos: number) => void) => {
    const pos = getPos();
    if (pos !== undefined) run(pos);
  };
  return (
    <NodeViewWrapper ref={box} className={`nbArgument ${folded ? "folded" : ""} ${selected ? "selected" : ""} ${node.child(0).content.size ? "" : "blank"}`}>
      <button
        type="button"
        className="iconButton small nbFold"
        contentEditable={false}
        disabled={!groups || readOnly}
        aria-expanded={!folded}
        aria-label={folded ? "Show the notes on this claim" : "Hide the notes on this claim"}
        title={folded ? "Show the notes" : "Hide the notes"}
        onClick={() => at((pos) => setFolded(editor, pos, !folded))}
      >
        {folded ? <ChevronRight /> : <ChevronDown />}
      </button>
      <NodeViewContent className="nbArgumentBody" />
      {!groups && !readOnly && (
        <p className="nbArgumentHint" contentEditable={false}>
          Drag notes here, or use “Add to the outline” on a note.
        </p>
      )}
      <BlockTools onDelete={deleteNode} what="outline">
        <button type="button" className="textButton quiet" title="Makes headings of the claim and its groups, with the notes under them" onClick={() => at((pos) => turnIntoHeadings(editor, pos))}>
          Turn into headings
        </button>
      </BlockTools>
      {carrying && (
        <div className="nbArgumentTakes" contentEditable={false}>
          {SIDE_ORDER.map((side) => (
            <Take key={side} side={side} />
          ))}
        </div>
      )}
    </NodeViewWrapper>
  );
}

function Take({ side }: { side: Side }) {
  const [over, setOver] = useState(false);
  return (
    <div data-take={side} className={over ? "over" : ""} onDragEnter={() => setOver(true)} onDragLeave={() => setOver(false)}>
      {SIDES[side]}
    </div>
  );
}

export const ArgumentWithView = ArgumentNode.extend({
  addNodeView: () =>
    ReactNodeViewRenderer(ArgumentView, {
      // Its own buttons and what is dropped on it are not the editor's.
      stopEvent: ({ event }) => event.target instanceof Element && !!event.target.closest(".nbFold, .nbArgumentTakes, .nbArgument > .nbBlockTools"),
    }),
});
