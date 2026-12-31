"use client";

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";

import type { ReaderNote } from "@/lib/api";
import { authorsAndYear } from "@/lib/format";
import { useGrowingList } from "@/lib/growing-list";
import { noteClip, clipText, workOf, writeClip } from "@/lib/notebook-clips";
import {
  countTags,
  filterNotes,
  keepFilter,
  kindOf,
  NO_FILTER,
  NOTE_KINDS,
  readFilter,
  relevantNotes,
  sameTag,
  searchNotes,
  type NoteFilter,
  type NotePaper,
  type Writing,
} from "@/lib/notebook-notes";
import { plainCitation } from "@/lib/notebook-schema";
import { COLOR_NAMES, folders as folderStore, libraryPapers, readerNotes, readingMaps, tagNote, useFreshNotes, type Pins } from "@/lib/notebook-store";
import { readPlace, keepPlace } from "@/lib/notebook-place";
import { loadMeanings, type WordMeanings } from "@/lib/word-meanings";

import { Close, FilterIcon, PinIcon, Search } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import type { Place } from "./notebook-nodes";
import { TagEditor } from "./note-tags";

export type NotesTab = "all" | "pinned" | "relevant";
const TABS: Array<{ id: NotesTab; label: string }> = [
  { id: "all", label: "All notes" },
  { id: "pinned", label: "Pinned" },
  { id: "relevant", label: "Relevant" },
];

const DATES = [
  { days: 0, label: "Any time" },
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 365, label: "Last year" },
];
const NO_MAPS: never[] = [];
/** Notes drawn at once. Thousands would make every key that is typed wait for them. */
const MOST_CARDS = 150;

/** Every note the reader has made, beside their writing. */
export function NotesPanel({
  notebookId,
  used,
  pins,
  tab,
  onTab,
  writing,
  asked,
  onAsked,
  onInsert,
  onOpen,
  onError,
}: {
  notebookId: string;
  /** The notes that are in the notebook already. */
  used: ReadonlySet<string>;
  pins: Pins;
  tab: NotesTab;
  onTab: (tab: NotesTab) => void;
  /** What is being written, as it was at the last pause. */
  writing: Writing;
  /** Words the writer asked for related thoughts on; they stay until dismissed. */
  asked: string | null;
  onAsked: (asked: string | null) => void;
  onInsert: (note: ReaderNote, paper: NotePaper | undefined) => void;
  onOpen: (place: Place) => void;
  onError: (caught: unknown) => void;
}) {
  useFreshNotes();
  const notes = readerNotes.use();
  const papers = libraryPapers.use();
  const folders = folderStore.use();
  const maps = readingMaps.use();
  const [q, setQ] = useState(() => readPlace(notebookId).search ?? "");
  useEffect(() => keepPlace(notebookId, { search: q }), [notebookId, q]);
  const [filter, setFilterState] = useState(() => readFilter(notebookId));
  const [filtering, setFiltering] = useState(false);
  const [meanings, setMeanings] = useState<WordMeanings | null>(null);
  const [now] = useState(() => Date.now());
  const id = useId();
  const setFilter = (change: Partial<NoteFilter>) => {
    const next = { ...filter, ...change };
    setFilterState(next);
    keepFilter(notebookId, next);
  };

  // Fetched once it is of use: the words themselves are found without it.
  const wants = !!q.trim() || tab === "relevant";
  useEffect(() => {
    if (!wants || meanings) return;
    let stopped = false;
    loadMeanings().then((loaded) => !stopped && setMeanings(loaded), () => undefined);
    return () => {
      stopped = true;
    };
  }, [wants, meanings]);

  const byId = useMemo(() => new Map<string, NotePaper>((papers ?? []).map((paper) => [paper.id, paper])), [papers]);
  const context = useMemo(() => ({ papers: byId, folders: folders ?? [], maps: maps ?? NO_MAPS, used, now }), [byId, folders, maps, used, now]);
  const inTab = useMemo(() => {
    if (tab !== "pinned") return notes ?? [];
    const known = new Map((notes ?? []).map((note) => [note.id, note]));
    return pins.ids.flatMap((noteId) => known.get(noteId) ?? []);
  }, [tab, notes, pins.ids]);
  const filtered = useMemo(() => filterNotes(inTab, filter, context), [inTab, filter, context]);
  const about = useMemo(() => (asked ? { selection: asked, paragraph: "", heading: "", question: "" } : writing), [asked, writing]);
  const found = useMemo(() => searchNotes(filtered, q, byId, meanings), [filtered, q, byId, meanings]);
  const relevant = useMemo(
    () => (tab === "relevant" ? relevantNotes(q.trim() ? [...found.exact, ...found.close] : filtered, about, meanings) : []),
    [tab, q, found, filtered, about, meanings],
  );
  const chips = activeChips(filter, setFilter, { byId, folders: folders ?? [], maps: maps ?? NO_MAPS });
  const listed = `${tab}|${q}|${JSON.stringify(filter)}`;
  const [shownFor, setMore] = useState({ listed, most: MOST_CARDS });
  const most = shownFor.listed === listed ? shownFor.most : MOST_CARDS;
  const rows = useGrowingList(Math.min(found.exact.length, most), listed);

  // The same functions each time, so that a pause in the writing doesn't draw every note again.
  const latest = useRef<NoteActions | null>(null);
  useEffect(() => {
    latest.current = {
      onPin: (note) => void pins.toggle(note.id).catch(onError),
      onTags: (note, tags) => void tagNote(note, tags).catch(onError),
      onInsert: (note) => onInsert(note, byId.get(note.paper_id)),
      onOpen: (note) => onOpen({ paperId: note.paper_id, page: note.page_number, quote: note.quote || null }),
    };
  });
  const [actions] = useState<NoteActions>(() => ({
    onPin: (note) => latest.current?.onPin(note),
    onTags: (note, tags) => latest.current?.onTags(note, tags),
    onInsert: (note) => latest.current?.onInsert(note),
    onOpen: (note) => latest.current?.onOpen(note),
  }));
  const card = (note: ReaderNote, shared?: string[]) => (
    <NoteCard
      key={note.id}
      note={note}
      paper={byId.get(note.paper_id)}
      used={used.has(note.id)}
      pinned={pins.has(note.id)}
      shared={shared?.join(", ")}
      actions={actions}
    />
  );

  return (
    <div className="nbNotes">
      <div className="nbSearch">
        <Search />
        <input
          type="search"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          placeholder="Search your notes"
          aria-label="Search your notes"
          onKeyDown={(event) => event.key === "Escape" && setQ("")}
        />
        <button
          type="button"
          className={`iconButton small ${chips.length ? "on" : ""}`}
          aria-expanded={filtering}
          aria-controls={`${id}-filters`}
          aria-label="Filter notes"
          title="Filter notes"
          onClick={() => setFiltering(!filtering)}
        >
          <FilterIcon />
        </button>
        {filtering && (
          <FilterMenu
            id={`${id}-filters`}
            filter={filter}
            onChange={setFilter}
            notes={notes ?? []}
            papers={byId}
            folders={folders ?? []}
            maps={maps ?? NO_MAPS}
            onClose={() => setFiltering(false)}
          />
        )}
      </div>
      {!!chips.length && (
        <div className="nbChips" aria-label="Filters in use">
          {chips.map((chip) => (
            <span key={chip.key} className="nbChip">
              <span>{chip.label}</span>
              <button type="button" onClick={chip.remove} aria-label={`Remove the filter ${chip.label}`} title="Remove">
                <Close />
              </button>
            </span>
          ))}
          {chips.length > 1 && (
            <button type="button" className="textButton quiet" onClick={() => setFilter({ ...NO_FILTER, sort: filter.sort })}>
              Clear all
            </button>
          )}
        </div>
      )}
      <div className="nbTabs" role="tablist" aria-label="Notes">
        {TABS.map(({ id: value, label }) => (
          <button key={value} type="button" role="tab" id={`${id}-${value}`} aria-selected={tab === value} aria-controls={`${id}-list`} onClick={() => onTab(value)}>
            {label}
            {value === "pinned" && !!pins.ids.length && <span className="foldCount">{pins.ids.length}</span>}
          </button>
        ))}
      </div>
      <div className="nbNoteList" role="tabpanel" id={`${id}-list`} aria-labelledby={`${id}-${tab}`}>
        {!notes ? (
          <p className="hint" role="status">
            <span className="spinner" aria-hidden /> Loading your notes…
          </p>
        ) : tab === "relevant" ? (
          <>
            <About asked={asked} writing={writing} onClear={() => onAsked(null)} />
            {relevant.map(({ note, shared }) => card(note, shared))}
            {!relevant.length && <p className="nbEmpty">{nothingRelevant(notes.length, about, !!chips.length || !!q.trim())}</p>}
          </>
        ) : (
          <>
            {!!inTab.length && (
              <div className="nbCount">
                <span role="status">
                  {found.exact.length === inTab.length ? count(inTab.length) : `${found.exact.length} of ${count(inTab.length)}`}
                </span>
                <select aria-label="Order" value={filter.sort} onChange={(event) => setFilter({ sort: event.target.value as NoteFilter["sort"] })}>
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                  <option value="paper">By paper</option>
                </select>
              </div>
            )}
            {found.exact.slice(0, rows).map((note) => card(note))}
            {found.exact.length > most && rows >= most && (
              <button type="button" className="button small nbMore" onClick={() => setMore({ listed, most: most + MOST_CARDS })}>
                Show {Math.min(MOST_CARDS, found.exact.length - most)} more
              </button>
            )}
            {!!found.close.length && <p className="nbListHead">{found.exact.length ? "Close in meaning" : "None has these words. Close in meaning:"}</p>}
            {found.close.map((note) => card(note))}
            {!found.exact.length && !found.close.length && (
              <p className="nbEmpty">
                {inTab.length
                  ? "No note matches."
                  : tab === "pinned"
                    ? "Notes you set aside for this notebook are kept here. Pin one with the pin on any note, here or while you read."
                    : "Highlights and margin notes from all your papers appear here. Open a paper and select some text to make the first."}{" "}
                {!!chips.length && !!inTab.length && (
                  <button type="button" className="textButton" onClick={() => setFilter({ ...NO_FILTER, sort: filter.sort })}>
                    Clear the filters
                  </button>
                )}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "note" : "notes"}`;

function nothingRelevant(total: number, about: Writing, narrowed: boolean): string {
  if (!total) return "Your notes on papers turn up here when they go with what you write.";
  if (!about.selection && !about.paragraph && !about.heading && !about.question) return "Start writing, and notes that go with your paragraph appear here when you pause.";
  return narrowed ? "None of the notes left by your search and filters is close to this." : "None of your notes is close to this.";
}

function About({ asked, writing, onClear }: { asked: string | null; writing: Writing; onClear: () => void }) {
  if (asked) {
    return (
      <div className="nbAbout">
        <p>
          Related to <q>{asked.length > 120 ? `${asked.slice(0, 120).trimEnd()}…` : asked}</q>
        </p>
        <button type="button" className="textButton quiet" onClick={onClear}>
          Back to what I’m writing
        </button>
      </div>
    );
  }
  const from = writing.selection ? "the words you selected" : writing.paragraph ? "the paragraph you’re writing" : writing.heading ? "this section’s heading" : writing.question ? "your research question" : null;
  return from ? <p className="nbAbout">For {from}. Updates when you pause.</p> : null;
}

interface NoteActions {
  onPin: (note: ReaderNote) => void;
  onTags: (note: ReaderNote, tags: string[]) => void;
  onInsert: (note: ReaderNote) => void;
  onOpen: (note: ReaderNote) => void;
}

const NoteCard = memo(function NoteCard({
  note,
  paper,
  used,
  pinned,
  shared,
  actions,
}: {
  note: ReaderNote;
  paper: NotePaper | undefined;
  used: boolean;
  pinned: boolean;
  /** The words it shares with what is written. */
  shared?: string;
  actions: NoteActions;
}) {
  const [whole, setWhole] = useState(false);
  const long = note.quote.length > 320;
  return (
    <article
      className={`nbNote ${note.color ? `mark-${note.color}` : ""}`}
      draggable
      onDragStart={(event) => {
        const work = workOf(paper as Parameters<typeof workOf>[0]);
        const clip = noteClip(note, work);
        writeClip(event.dataTransfer, clip, clipText(clip, plainCitation({ work, page: note.page_number })));
        event.dataTransfer.effectAllowed = "copy";
      }}
    >
      {note.quote && (
        <blockquote>
          {long && !whole ? `${note.quote.slice(0, 280).trimEnd()}… ` : note.quote}
          {long && (
            <button type="button" className="textButton quiet" onClick={() => setWhole(!whole)}>
              {whole ? "Less" : "More"}
            </button>
          )}
        </blockquote>
      )}
      {note.text.trim() && <Markdown text={note.text} />}
      {shared && <p className="nbShared">Shares {shared}</p>}
      <p className="nbWhere">
        <button type="button" className="nbSource" onClick={() => actions.onOpen(note)} title={paper ? `Open “${paper.title}” at this passage` : "Open the paper"}>
          {paper ? <MathText text={authorsAndYear(paper.authors.length ? paper.authors : [paper.title], paper.year)} /> : "Open the paper"}, p. {note.page_number}
        </button>
        {used && <span className="nbUsed">In this notebook</span>}
      </p>
      <footer>
        <TagEditor tags={note.tags} onChange={(tags) => actions.onTags(note, tags)} quiet />
        <span className="nbNoteActions">
          <button
            type="button"
            className={`iconButton small ${pinned ? "on" : ""}`}
            aria-pressed={pinned}
            aria-label={pinned ? "Unpin" : "Pin to this notebook"}
            title={pinned ? "Unpin" : "Pin to this notebook"}
            onClick={() => actions.onPin(note)}
          >
            <PinIcon />
          </button>
          <button type="button" className="button small" onClick={() => actions.onInsert(note)} title="Put it where you are writing, or drag it there">
            Insert
          </button>
        </span>
      </footer>
    </article>
  );
});

interface Named {
  byId: ReadonlyMap<string, NotePaper>;
  folders: ReadonlyArray<{ id: string; name: string }>;
  maps: ReadonlyArray<{ id: string; topic: string }>;
}

function activeChips(filter: NoteFilter, onChange: (change: Partial<NoteFilter>) => void, { byId, folders, maps }: Named) {
  const drop = <K extends "papers" | "folders" | "maps" | "kinds" | "colors" | "tags">(name: K, value: NoteFilter[K][number]) =>
    () => onChange({ [name]: (filter[name] as string[]).filter((each) => each !== value) } as Partial<NoteFilter>);
  return [
    ...filter.folders.map((id) => ({ key: `f${id}`, label: folders.find((folder) => folder.id === id)?.name ?? "Folder", remove: drop("folders", id) })),
    ...filter.maps.map((id) => ({ key: `m${id}`, label: maps.find((map) => map.id === id)?.topic ?? "Reading map", remove: drop("maps", id) })),
    ...filter.papers.map((id) => ({ key: `p${id}`, label: byId.get(id)?.title ?? "Paper", remove: drop("papers", id) })),
    ...filter.kinds.map((kind) => ({ key: kind, label: NOTE_KINDS.find(({ value }) => value === kind)?.label ?? kind, remove: drop("kinds", kind) })),
    ...filter.colors.map((color) => ({ key: color, label: COLOR_NAMES[color], remove: drop("colors", color) })),
    ...filter.tags.map((tag) => ({ key: `t${tag}`, label: tag, remove: drop("tags", tag) })),
    ...(filter.days ? [{ key: "days", label: DATES.find(({ days }) => days === filter.days)?.label ?? "Date", remove: () => onChange({ days: 0 }) }] : []),
    ...(filter.used !== "any" ? [{ key: "used", label: filter.used === "used" ? "In this notebook" : "Not used yet", remove: () => onChange({ used: "any" }) }] : []),
  ];
}

function FilterMenu({
  id,
  filter,
  onChange,
  notes,
  papers,
  folders,
  maps,
  onClose,
}: {
  id: string;
  filter: NoteFilter;
  onChange: (change: Partial<NoteFilter>) => void;
  notes: ReaderNote[];
  papers: ReadonlyMap<string, NotePaper>;
  folders: ReadonlyArray<{ id: string; name: string; parent_id: string | null }>;
  maps: ReadonlyArray<{ id: string; topic: string }>;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState("");
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!root.current?.contains(target) && !target.closest(`[aria-controls="${CSS.escape(id)}"]`)) onClose();
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [id, onClose]);

  const words = source.trim().toLowerCase();
  const noted = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) counts.set(note.paper_id, (counts.get(note.paper_id) ?? 0) + 1);
    return counts;
  }, [notes]);
  const tags = useMemo(() => countTags(notes), [notes]);
  const toggle = (name: "papers" | "folders" | "maps" | "kinds" | "colors" | "tags", value: string) => {
    const now = filter[name] as string[];
    const has = now.some((each) => (name === "tags" ? sameTag(each, value) : each === value));
    onChange({ [name]: has ? now.filter((each) => !(name === "tags" ? sameTag(each, value) : each === value)) : [...now, value] } as Partial<NoteFilter>);
  };
  const box = (name: Parameters<typeof toggle>[0], value: string, label: React.ReactNode, aside?: React.ReactNode) => (
    <label key={value} className="nbFilterRow">
      <input type="checkbox" checked={(filter[name] as string[]).some((each) => (name === "tags" ? sameTag(each, value) : each === value))} onChange={() => toggle(name, value)} />
      <span>{label}</span>
      {aside !== undefined && <span className="foldCount">{aside}</span>}
    </label>
  );
  const matches = (text: string) => !words || text.toLowerCase().includes(words);
  const kinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) counts.set(kindOf(note), (counts.get(kindOf(note)) ?? 0) + 1);
    return counts;
  }, [notes]);
  const shownFolders = folders.filter((folder) => matches(folder.name));
  const shownMaps = maps.filter((map) => matches(map.topic));
  const shownPapers = [...papers.values()].filter((paper) => noted.has(paper.id) && matches(`${paper.title} ${paper.authors.join(" ")}`));

  return (
    <div className="nbFilterMenu" id={id} ref={root} role="dialog" aria-label="Filter notes" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <fieldset>
        <legend>Source</legend>
        <input type="search" autoFocus value={source} onChange={(event) => setSource(event.target.value)} placeholder="Find a paper, folder or reading map" aria-label="Find a source" />
        <div className="nbFilterScroll">
          {!!shownFolders.length && <p>Folders</p>}
          {shownFolders.map((folder) => box("folders", folder.id, folder.name))}
          {!!shownMaps.length && <p>Reading maps</p>}
          {shownMaps.map((map) => box("maps", map.id, map.topic))}
          {!!shownPapers.length && <p>Papers with notes</p>}
          {shownPapers.map((paper) => box("papers", paper.id, <MathText text={paper.title} />, noted.get(paper.id)))}
          {!shownFolders.length && !shownMaps.length && !shownPapers.length && <p>Nothing found.</p>}
        </div>
      </fieldset>
      <fieldset>
        <legend>Type</legend>
        {NOTE_KINDS.map(({ value, label }) => box("kinds", value, value === "annotation" ? "Annotations (highlights with a note)" : label, kinds.get(value) ?? 0))}
      </fieldset>
      <fieldset>
        <legend>Tags</legend>
        {tags.length ? (
          <div className="nbFilterScroll">{tags.map(([tag, times]) => box("tags", tag, tag, times))}</div>
        ) : (
          <p className="hint">Add tags of your own to notes, here or while you read, to filter by them.</p>
        )}
      </fieldset>
      <fieldset>
        <legend>Highlight color</legend>
        <div className="nbFilterColors">
          {(["yellow", "green", "blue", "pink"] as const).map((color) => (
            <button
              key={color}
              type="button"
              className={`swatch hl-${color}`}
              aria-pressed={filter.colors.includes(color)}
              aria-label={COLOR_NAMES[color]}
              title={COLOR_NAMES[color]}
              onClick={() => toggle("colors", color)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="nbFilterLast">
        <label>
          <span>Made</span>
          <select value={filter.days} onChange={(event) => onChange({ days: Number(event.target.value) })}>
            {DATES.map(({ days, label }) => (
              <option key={days} value={days}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>In this notebook</span>
          <select value={filter.used} onChange={(event) => onChange({ used: event.target.value as NoteFilter["used"] })}>
            <option value="any">Used or not</option>
            <option value="unused">Not used yet</option>
            <option value="used">Already used</option>
          </select>
        </label>
      </fieldset>
    </div>
  );
}
