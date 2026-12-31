"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { ReaderNote } from "@/lib/api";
import { countTags, sameTag } from "@/lib/notebook-notes";
import { readerNotes, tagNote, usePins } from "@/lib/notebook-store";

import { Check, Close, PinIcon, Plus, TagIcon } from "./icons";

/** The tags of a note, with a cross on each, and a list to add more from. New ones are made there. */
export function TagEditor({ tags, onChange, quiet = false }: { tags: string[]; onChange: (tags: string[]) => void; /** Shows the button only on hover while there are no tags. */ quiet?: boolean }) {
  const notes = readerNotes.use();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const root = useRef<HTMLSpanElement>(null);
  const known = useMemo(() => countTags([...(notes ?? []), { tags }]).map(([tag]) => tag), [notes, tags]);
  const has = (tag: string) => tags.some((own) => sameTag(own, tag));
  const words = text.trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 40);
  const shown = known.filter((tag) => tag.toLowerCase().includes(words.toLowerCase()));
  const makes = !!words && !known.some((tag) => sameTag(tag, words));
  const toggle = (tag: string) => {
    onChange(has(tag) ? tags.filter((own) => !sameTag(own, tag)) : [...tags, tag]);
    setText("");
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <span className={`noteTags ${quiet && !tags.length && !open ? "quiet" : ""}`} ref={root} onClick={(event) => event.stopPropagation()}>
      {tags.map((tag) => (
        <span key={tag} className="noteTag">
          {tag}
          <button type="button" onClick={() => toggle(tag)} aria-label={`Remove the tag ${tag}`} title="Remove">
            <Close />
          </button>
        </span>
      ))}
      <span className="tagPicker">
        <button type="button" className="textButton quiet" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
          <TagIcon /> {tags.length ? "Tags" : "Add tag"}
        </button>
        {open && (
          <span
            className="tagMenu"
            role="dialog"
            aria-label="Tags"
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") setOpen(false);
            }}
          >
            <input
              autoFocus
              value={text}
              maxLength={41}
              placeholder={known.length ? "Find or create a tag" : "Name a tag, such as critiques"}
              aria-label="Find or create a tag"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                const match = known.find((tag) => sameTag(tag, words)) ?? (makes ? words : shown[0]);
                if (words && match) toggle(match);
              }}
            />
            <span className="tagChoices">
              {shown.map((tag) => (
                <button key={tag} type="button" role="checkbox" aria-checked={has(tag)} onClick={() => toggle(tag)}>
                  <span className="menuCheck">{has(tag) && <Check />}</span>
                  {tag}
                </button>
              ))}
              {makes && (
                <button type="button" onClick={() => toggle(words)}>
                  <span className="menuCheck">
                    <Plus />
                  </span>
                  Create “{words}”
                </button>
              )}
            </span>
          </span>
        )}
      </span>
    </span>
  );
}

/** What can be done with a note while reading, for the notebook being worked on. */
export interface NoteTools {
  notebookId: string | null;
  notebookTitle: string;
  /** Called after tags change, for the page's own copy of the note. */
  onTags: (note: { id: string; kind: ReaderNote["kind"] }, tags: string[]) => void;
  onError: (caught: unknown) => void;
  /** Start a notebook, for the first note that is pinned. */
  onStart: () => Promise<string>;
  /** Put the note in the notebook. */
  onAdd: (note: { id: string; kind: ReaderNote["kind"] }) => void;
}
const NoteToolsContext = createContext<NoteTools | null>(null);
export const NoteToolsProvider = NoteToolsContext.Provider;

/** Tags, a pin and "Add to notebook" on a note in the reader. */
export function NoteToolbar({ id, kind, tags }: { id: string; kind: ReaderNote["kind"]; tags: string[] }) {
  const tools = useContext(NoteToolsContext);
  if (!tools) return null;
  return <Tools id={id} kind={kind} tags={tags} tools={tools} />;
}

function Tools({ id, kind, tags, tools }: { id: string; kind: ReaderNote["kind"]; tags: string[]; tools: NoteTools }) {
  const pins = usePins(tools.notebookId);
  const [asking, setAsking] = useState(false);
  const pinned = pins.has(id);
  async function pin() {
    if (tools.notebookId) return pins.toggle(id).catch(tools.onError);
    setAsking(true);
    try {
      const { client } = await import("@/lib/api");
      const made = await tools.onStart();
      await client.setPinned(made, id, true);
    } catch (caught) {
      tools.onError(caught);
    } finally {
      setAsking(false);
    }
  }
  const name = tools.notebookTitle || "your notebook";
  return (
    <div className="noteTools" onClick={(event) => event.stopPropagation()} onMouseUp={(event) => event.stopPropagation()}>
      <TagEditor
        tags={tags}
        onChange={(next) =>
          void tagNote({ id, kind }, next).then((saved) => tools.onTags({ id, kind }, saved), tools.onError)
        }
      />
      <button
        type="button"
        className={`textButton quiet ${pinned ? "on" : ""}`}
        aria-pressed={pinned}
        disabled={asking}
        onClick={() => void pin()}
        title={pinned ? `Take it off the notes pinned to ${name}` : `Set it aside for ${name}`}
      >
        <PinIcon /> {pinned ? "Pinned" : "Pin"}
      </button>
      <button type="button" className="textButton quiet" onClick={() => tools.onAdd({ id, kind })} title={`Put it in ${name}`}>
        <Plus /> Add to notebook
      </button>
    </div>
  );
}
