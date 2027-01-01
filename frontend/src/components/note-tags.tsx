"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { NotebookSummary, NotebookUse, ReaderNote } from "@/lib/api";
import { researchOf } from "@/lib/folder-path";
import { offeredTags, sameTag, tidyTag } from "@/lib/notebook-notes";
import { folders as folderStore, notebooks, noteTags, pinNote, readerNotes, startNotebook, tagNote, usePinnedTo } from "@/lib/notebook-store";

import { Check, Close, PinIcon, Plus, TagIcon } from "./icons";

interface Pick {
  id: string;
  label: string;
  on: boolean;
}

/** A button with a list to tick things in. What is typed narrows the list, or names a new one. */
function PickMenu({
  label,
  button,
  title,
  on = false,
  className = "",
  picks,
  maxLength,
  placeholder,
  make,
  always = false,
  onOpen,
  onToggle,
  onMake,
}: {
  label: string;
  button: React.ReactNode;
  title: string;
  /** The button stands out. */
  on?: boolean;
  className?: string;
  picks: Pick[];
  maxLength: number;
  placeholder: string;
  /** What the line for a new one says. */
  make: (words: string) => string;
  /** A new one can be made without a name. */
  always?: boolean;
  onOpen?: (open: boolean) => void;
  onToggle: (pick: Pick) => void;
  onMake: (words: string) => void;
}) {
  const [open, setOpenState] = useState(false);
  const [text, setText] = useState("");
  const root = useRef<HTMLSpanElement>(null);
  const words = text.trim();
  const shown = picks.filter((pick) => pick.label.toLowerCase().includes(words.toLowerCase()));
  const same = words ? picks.find((pick) => sameTag(pick.label, words)) : undefined;
  const makes = words ? !same : always;
  const setOpen = (next: boolean) => {
    setOpenState(next);
    setText("");
    onOpen?.(next);
  };
  const toggle = (pick: Pick) => {
    onToggle(pick);
    setText("");
  };
  const makeOne = () => {
    onMake(words);
    setText("");
  };

  const close = useRef(setOpen);
  useEffect(() => {
    close.current = setOpen;
  });
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close.current(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <span className={`tagPicker ${className} ${open ? "open" : ""}`} ref={root}>
      <button type="button" className={`textButton quiet ${on ? "on" : ""}`} aria-expanded={open} aria-haspopup="dialog" title={title} onClick={() => setOpen(!open)}>
        {button}
      </button>
      {open && (
        <span
          className="tagMenu"
          role="dialog"
          aria-label={label}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key !== "Escape") return;
            setOpen(false);
            root.current?.querySelector<HTMLButtonElement>(":scope > button")?.focus();
          }}
        >
          <input
            autoFocus
            value={text}
            maxLength={maxLength}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (same) toggle(same);
              else if (words) makeOne();
            }}
          />
          <span className="tagChoices">
            {shown.map((pick) => (
              <button key={pick.id} type="button" role="checkbox" aria-checked={pick.on} onClick={() => toggle(pick)}>
                <span className="menuCheck">{pick.on && <Check />}</span>
                {pick.label}
              </button>
            ))}
            {makes && (
              <button type="button" onClick={makeOne}>
                <span className="menuCheck">
                  <Plus />
                </span>
                {make(words)}
              </button>
            )}
          </span>
        </span>
      )}
    </span>
  );
}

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
  const setUp = noteTags.use();
  const [open, setOpen] = useState(false);
  const has = (tag: string) => tags.some((own) => sameTag(own, tag));
  const known = useMemo(() => offeredTags(setUp ?? [], [...(notes ?? []), { tags }]), [setUp, notes, tags]);
  const toggle = (tag: string) => onChange(has(tag) ? tags.filter((own) => !sameTag(own, tag)) : [...tags, tag]);

  return (
    <span className={`noteTags ${quiet && !tags.length && !open ? "quiet" : ""}`} onClick={(event) => event.stopPropagation()}>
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
      <PickMenu
        label="Tags"
        title="Tag this note"
        button={
          <>
            <TagIcon /> {tags.length ? "Tags" : "Add tag"}
          </>
        }
        picks={known.map((tag) => ({ id: tag.toLowerCase(), label: tag, on: has(tag) }))}
        maxLength={41}
        placeholder={known.length ? "Find or create a tag" : "Name a tag, such as critiques"}
        make={(words) => `Create “${tidyTag(words)}”`}
        onOpen={setOpen}
        onToggle={({ label }) => toggle(label)}
        onMake={(words) => tidyTag(words) && !has(tidyTag(words)) && toggle(tidyTag(words))}
      />
    </span>
  );
}

/** Ticks the notebooks that a note is set aside for. Each notebook has pins of its own. */
function PinPicker({ id, tools }: { id: string; tools: NoteTools }) {
  const all = notebooks.use();
  const folders = folderStore.use();
  const pinnedTo = usePinnedTo(id);
  const titles = (all ?? []).filter((each) => pinnedTo.includes(each.id)).map(nameOf);
  const research = researchOf(folders ?? [], tools.folderId);
  const current = all?.find((each) => each.id === tools.notebookId);
  const others = (all ?? []).filter(
    (each) => each !== current && (pinnedTo.includes(each.id) || (!!folders && researchOf(folders, each.folder_id) === research)),
  );
  const picks = current ? [current, ...others] : others;
  return (
    <PickMenu
      label="Pin to notebooks"
      className="pinPicker"
      title={titles.length ? `Pinned to ${titles.join(", ")}` : "Pin it to a notebook, to have it at hand there"}
      on={!!titles.length}
      button={
        <>
          <PinIcon /> {titles.length ? "Pinned" : "Pin"}
        </>
      }
      picks={picks.map((each) => ({ id: each.id, label: nameOf(each), on: pinnedTo.includes(each.id) }))}
      maxLength={200}
      placeholder={picks.length ? "Find or name a notebook" : "Name a notebook"}
      always
      make={(words) => (words ? `New notebook “${words}”` : "New notebook")}
      onToggle={(pick) => void pinNote(pick.id, id, !pick.on).catch(tools.onError)}
      onMake={(words) => void startNotebook(words, tools.folderId).then((made) => pinNote(made.id, id, true)).catch(tools.onError)}
    />
  );
}
const nameOf = (notebook: NotebookSummary) => notebook.title || "Untitled notebook";

/** What can be done with a note while reading, for the notebook being worked on. */
export interface NoteTools {
  notebookId: string | null;
  notebookTitle: string;
  /** The folder of the paper, whose workspace has the notebooks to pin to. */
  folderId: string | null;
  /** Called after tags change, for the page's own copy of the note. */
  onTags: (note: { id: string; kind: ReaderNote["kind"] }, tags: string[]) => void;
  onError: (caught: unknown) => void;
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
  const name = !tools.notebookId ? "a notebook" : tools.notebookTitle || "your untitled notebook";
  return (
    <div className="noteTools" onClick={(event) => event.stopPropagation()} onMouseUp={(event) => event.stopPropagation()}>
      <TagEditor
        tags={tags}
        onChange={(next) =>
          void tagNote({ id, kind }, next).then((saved) => tools.onTags({ id, kind }, saved), tools.onError)
        }
      />
      <PinPicker id={id} tools={tools} />
      <button type="button" className="textButton quiet" onClick={() => tools.onAdd({ id, kind })} title={`Put it in ${name}`}>
        <Plus /> Add to notebook
      </button>
      <NoteUses uses={tools.usesOf({ id, kind })} onUse={tools.onUse} />
    </div>
  );
}

const FEW = 3;

/** The sentences of the notebooks that a note stands behind. */
export function NoteUses<T extends { notebook_id: string; notebook_title: string; at: number; sentence: string }>({ uses, onUse, title = "Used in" }: { uses: T[]; onUse: (use: T) => void; title?: string }) {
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
