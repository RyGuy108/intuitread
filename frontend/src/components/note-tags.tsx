"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { NotebookUse, ReaderNote } from "@/lib/api";
import { countTags, sameTag } from "@/lib/notebook-notes";
import { pinNote, readerNotes, tagNote, usePins } from "@/lib/notebook-store";

import { Check, Close, PinIcon, Plus, TagIcon } from "./icons";

/** The tags of a note, with a cross on each, and a list to add more from. New ones are made there. */
export function TagEditor({
  tags,
  onChange,
  onPick,
  quiet = false,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  /** Press a tag itself, to list the notes that have it. */
  onPick?: (tag: string) => void;
  /** Shows the button only on hover while there are no tags. */
  quiet?: boolean;
}) {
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
          {onPick ? (
            <button type="button" className="tagName" onClick={() => onPick(tag)} title={`Show only notes tagged ${tag}`}>
              {tag}
            </button>
          ) : (
            tag
          )}
          <button type="button" onClick={() => toggle(tag)} aria-label={`Remove the tag ${tag}`} title="Remove">
            <Close />
          </button>
        </span>
      ))}
      <span className="tagPicker">
        <button type="button" className="textButton quiet" aria-expanded={open} aria-haspopup="dialog" title="Tag this note" onClick={() => setOpen(!open)}>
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
  /** Asks which notebook, for the first note that is pinned. Null when none was chosen. */
  onChoose: () => Promise<string | null>;
  /** Put the note in the notebook. */
  onAdd: (note: { id: string; kind: ReaderNote["kind"] }) => void;
  /** Where in the notebooks the note is used. */
  usesOf: (note: { id: string; kind: ReaderNote["kind"] }) => NotebookUse[];
  /** Open the notebook there. */
  onUse: (use: NotebookUse) => void;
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
      const chosen = await tools.onChoose();
      if (chosen) await pinNote(chosen, id, true);
    } catch (caught) {
      tools.onError(caught);
    } finally {
      setAsking(false);
    }
  }
  const name = !tools.notebookId ? "a notebook" : tools.notebookTitle || "your untitled notebook";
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
      <NoteUses uses={tools.usesOf({ id, kind })} onUse={tools.onUse} />
    </div>
  );
}

const FEW = 3;

/** The sentences of the notebooks that a note stands behind. */
export function NoteUses({ uses, onUse, title = "Used in" }: { uses: NotebookUse[]; onUse: (use: NotebookUse) => void; title?: string }) {
  const [all, setAll] = useState(false);
  if (!uses.length) return null;
  return (
    <div className="noteUses">
      <p>{title}</p>
      <ul>
        {uses.slice(0, all ? undefined : FEW).map((use) => (
          <li key={`${use.notebook_id} ${use.at}`}>
            <button type="button" onClick={() => onUse(use)} title="Open the notebook here">
              <strong>{use.notebook_title || "Untitled notebook"}</strong>
              <span>{use.sentence || "As a passage of its own"}</span>
            </button>
          </li>
        ))}
      </ul>
      {!all && uses.length > FEW && (
        <button type="button" className="textButton quiet" onClick={() => setAll(true)}>
          Show all {uses.length}
        </button>
      )}
    </div>
  );
}
