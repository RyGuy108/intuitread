"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { MarginNote, SharedNote } from "@/lib/api";
import { dropDraft, keepDraft, keepNewNote, marginDraft, newMarginDraft, readDraft, readNewNote } from "@/lib/drafts";
import { layMargin, type MarginItem } from "@/lib/margin-layout";
import { personColor, replyCount } from "@/lib/teams";

import { ChevronDown, MarginIcon } from "./icons";
import { Markdown } from "./markdown";
import { NoteEditor } from "./note-editor";
import { NoteToolbar, TagEditor } from "./note-tags";
import { PersonName } from "./team-notes";

/** Between two notes, and between the last one and the end of the page. */
const GAP = 8;
/** How high the button for a stack is, as in globals.css. */
const STACK = 28;

function NoteLabel({ text = "Margin note" }: { text?: string }) {
  return (
    <p className="marginNoteLabel">
      <MarginIcon />
      <span>{text}</span>
    </p>
  );
}

export interface MarginNotesProps {
  paperId: string;
  pageNumber: number;
  height: number;
  /** The same as CSS, which follows a pinch as it happens. */
  cssHeight: string;
  notes: MarginNote[];
  /** Teammates' margin notes, to read. */
  teamNotes: SharedNote[];
  /** The page being read: only its button is among those that Tab goes to. */
  current: boolean;
  /** A note was asked for: at this height on the page, or where the reader is looking. */
  starts: { y: number | null } | null;
  onStarted: () => void;
  onTeamNote: (note: SharedNote) => void;
  onCreate: (page: number, y: number, text: string, tags: string[], toNotebook?: boolean) => Promise<void>;
  onUpdate: (note: MarginNote, text: string) => void;
  onDelete: (note: MarginNote) => void;
}

/** The margin beside a page. A click on an empty spot starts a note there. */
export function MarginNotes({
  paperId,
  pageNumber,
  height,
  cssHeight,
  notes,
  teamNotes,
  current,
  starts,
  onStarted,
  onTeamNote,
  onCreate,
  onUpdate,
  onDelete,
}: MarginNotesProps) {
  const newKey = newMarginDraft(paperId, pageNumber);
  // A note typed here before a reload and never saved comes back open.
  const [draft, setDraftState] = useState(() => readNewNote(newKey));
  const [restored, setRestored] = useState(draft !== null);
  const [tags, setTags] = useState<string[]>([]);
  const saving = useRef(false);
  const setDraft = (next: { y: number; text: string } | null) => {
    if (next) keepNewNote(newKey, next);
    else {
      dropDraft(newKey);
      setRestored(false);
    }
    setDraftState(next);
  };
  /** Once, however often Save is pressed. A note that can't be saved stays open; the reader is told. */
  async function create(toNotebook = false) {
    if (!draft?.text.trim() || saving.current) return;
    saving.current = true;
    try {
      await onCreate(pageNumber, draft.y, draft.text, tags, toNotebook);
      setDraft(null);
      setTags([]);
    } catch {
      // said by the reader, and the note is still here
    } finally {
      saving.current = false;
    }
  }
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const column = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLDivElement>(null);

  /** Starts a note at a height on the page. One that has words in it stays where it is. */
  function startAt(y: number) {
    if (!draft?.text.trim()) setDraft({ y: Math.min(0.98, Math.max(0, y)), text: draft?.text ?? "" });
    requestAnimationFrame(() => column.current?.querySelector<HTMLElement>(".draft textarea")?.focus());
  }
  /** Near the top of what is in view of this page. */
  function startInView() {
    const element = column.current;
    const view = element?.closest(".pages")?.getBoundingClientRect();
    if (!element?.offsetWidth || !view) return;
    const { top } = element.getBoundingClientRect();
    startAt((Math.max(view.top - top, 0) + view.height * 0.12) / height);
  }
  const asked = useRef({ startAt, startInView, onStarted });
  useEffect(() => {
    asked.current = { startAt, startInView, onStarted };
  });
  useEffect(() => {
    if (!starts) return;
    if (starts.y === null) asked.current.startInView();
    else asked.current.startAt(starts.y);
    asked.current.onStarted();
  }, [starts]);

  // The stack that is open, by one of its notes.
  const [opened, setOpened] = useState<string | null>(null);
  const [stacks, setStacks] = useState<Array<{ ids: string[]; open: boolean }>>([]);
  const closed = new Set(stacks.flatMap(({ ids, open }) => (open ? [] : ids)));
  /** How high each note is when it is not being written in. */
  const resting = useRef(new Map<string, number>());

  const spots = [
    ...notes.map((n) => ({ id: n.id, y: n.y })),
    ...teamNotes.map((n) => ({ id: n.id, y: n.y ?? 0 })),
    ...(draft ? [{ id: "draft", y: draft.y }] : []),
  ];
  const layoutKey = JSON.stringify([spots, editing?.id, opened, stacks, height]);

  // Positions are written straight to the DOM because they depend on how high the notes are drawn,
  // which changes whenever the column gets narrower or wider (e.g. when the side panel is resized).
  useLayoutEffect(() => {
    const element = column.current;
    const head = heading.current;
    const page = element?.parentElement?.querySelector<HTMLElement>(".pdfPage");
    if (!element || !head || !page) return;
    const cards = Array.from(element.querySelectorAll<HTMLElement>("[data-note]"));
    const lay = () => {
      const items = cards.map((card): MarginItem => {
        const id = card.dataset.note!;
        const y = Number(card.dataset.y) * page.offsetHeight;
        if (id === "draft") return { id, y, height: card.offsetHeight, fresh: true };
        if (!card.classList.contains("editing")) resting.current.set(id, card.offsetHeight);
        return { id, y, height: resting.current.get(id) ?? card.offsetHeight, now: card.offsetHeight };
      });
      const room = { top: head.offsetHeight, bottom: page.offsetHeight - GAP, gap: GAP, stack: STACK };
      const plan = layMargin(items, room, new Set([opened ?? "", editing?.id ?? ""]));
      for (const card of cards) card.style.top = `${plan.tops.get(card.dataset.note!) ?? 0}px`;
      for (const { ids, top } of plan.stacks) {
        const button = element.querySelector<HTMLElement>(`[data-stack="${ids[0]}"]`);
        if (button) button.style.top = `${top}px`;
      }
      // An open stack or a note being written can take more than the page: the next page waits below.
      element.style.minHeight = plan.bottom > room.bottom ? `${plan.bottom + GAP}px` : "";
      const next = plan.stacks.map(({ ids, open }) => ({ ids, open }));
      setStacks((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
    };
    lay();
    const observer = new ResizeObserver(lay);
    for (const each of [head, page, ...cards]) observer.observe(each);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key has all that matters of these
  }, [layoutKey]);

  function toggleStack({ ids, open }: { ids: string[]; open: boolean }) {
    setOpened(open ? null : ids[0]);
    // What is typed in one of them is kept for when it is opened again.
    if (open && editing && ids.includes(editing.id)) setEditing(null);
  }
  // Near its place from the start: a box takes the keyboard as it is drawn, and is scrolled to.
  const card = (id: string, y: number, more = "") => ({
    "data-note": id,
    "data-y": y,
    style: { top: y * height } as React.CSSProperties,
    inert: closed.has(id),
    className: `marginNote ${more} ${closed.has(id) ? "stacked" : ""}`,
  });

  return (
    <div
      ref={column}
      className="marginColumn"
      style={{ height: cssHeight, "--page-height": cssHeight } as React.CSSProperties}
      role="group"
      aria-label={`Margin notes for page ${pageNumber}`}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        startAt((event.clientY - event.currentTarget.getBoundingClientRect().top) / height);
      }}
    >
      <div className="marginHeading" ref={heading}>
        <MarginIcon />
        <span>Margin notes</span>
        <button type="button" className="button small marginStart" tabIndex={current ? 0 : -1} onClick={startInView}>
          Add a note
        </button>
      </div>
      {stacks.map((stack) => (
        <button
          key={stack.ids[0]}
          type="button"
          data-stack={stack.ids[0]}
          className={`marginStack ${stack.open ? "open" : ""}`}
          aria-expanded={stack.open}
          title={stack.open ? "Fold these notes together" : "Show these notes"}
          onClick={() => toggleStack(stack)}
        >
          <MarginIcon />
          <span>{stack.ids.length} notes</span>
          <ChevronDown />
        </button>
      ))}
      {notes.map((note) => (
        <article key={note.id} {...card(note.id, note.y, editing?.id === note.id ? "editing" : "")}>
          <NoteLabel />
          {editing?.id === note.id ? (
            <>
              <NoteEditor
                label="Edit margin note"
                sources={false}
                value={editing.text}
                onChange={(text) => {
                  setEditing({ id: note.id, text });
                  keepDraft(marginDraft(note.id), text, note.text);
                }}
                autoFocus
                rows={4}
                onSubmit={() => {
                  if (editing.text.trim()) onUpdate(note, editing.text);
                  setEditing(null);
                }}
                onCancel={() => {
                  dropDraft(marginDraft(note.id));
                  setEditing(null);
                }}
              />
              <div className="tipActions">
                <button
                  className="button small primary"
                  onClick={() => {
                    if (editing.text.trim()) onUpdate(note, editing.text);
                    setEditing(null);
                  }}
                >
                  Save
                </button>
                <button className="textButton danger" onClick={() => onDelete(note)}>
                  Delete
                </button>
              </div>
            </>
          ) : (
            <div
              role="button"
              tabIndex={0}
              className="marginNoteBody"
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("a")) return;
                setEditing({ id: note.id, text: readDraft(marginDraft(note.id)) ?? note.text });
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") setEditing({ id: note.id, text: readDraft(marginDraft(note.id)) ?? note.text });
              }}
            >
              <Markdown text={note.text} />
            </div>
          )}
          <NoteToolbar id={note.id} kind="margin" tags={note.tags} />
        </article>
      ))}
      {teamNotes.map((note) => (
        <article
          key={note.id}
          {...card(note.id, note.y ?? 0, "teamMarginNote")}
          style={{ top: (note.y ?? 0) * height, "--person": personColor(note.user_id) } as React.CSSProperties}
        >
          <NoteLabel />
          <PersonName userId={note.user_id} name={note.name} />
          <div className="marginNoteBody read">
            <Markdown text={note.text} />
          </div>
          <button type="button" className="textButton" onClick={() => onTeamNote(note)}>
            {note.replies.length ? replyCount(note) : "Reply"}
          </button>
        </article>
      ))}
      {draft && (
        <article {...card("draft", draft.y, "draft editing")}>
          <NoteLabel text="New margin note" />
          <NoteEditor
            label="New margin note"
            sources={false}
            value={draft.text}
            onChange={(text) => setDraft({ ...draft, text })}
            autoFocus={!restored}
            rows={4}
            placeholder="Write a note. Markdown and [[links]] work."
            onSubmit={() => void create()}
            onCancel={() => setDraft(null)}
          />
          {restored && <p className="hint">You typed this earlier but didn’t save it.</p>}
          <TagEditor tags={tags} onChange={setTags} />
          <div className="tipActions">
            <button className="button small primary" disabled={!draft.text.trim()} onClick={() => void create()}>
              Save
            </button>
            <button className="button small" disabled={!draft.text.trim()} onClick={() => void create(true)} title="Save it here, and put it in your notebook with a link to this page">
              Save to notebook too
            </button>
            <button className="textButton quiet" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </article>
      )}
    </div>
  );
}
