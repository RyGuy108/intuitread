"use client";

import { Fragment, memo, useEffect, useId, useMemo, useRef, useState } from "react";

import type { Folder, ReaderNote } from "@/lib/api";
import { folderFamily, folderPath } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import { useGrowingList } from "@/lib/growing-list";
import { SIDE_ORDER, SIDES, type Side } from "@/lib/notebook-argument";
import { noteClip, clipText, workOf, writeClip } from "@/lib/notebook-clips";
import {
  byFolder,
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
  within,
  type NoteFilter,
  type NotePaper,
  type Writing,
} from "@/lib/notebook-notes";
import { plainCitation } from "@/lib/notebook-schema";
import { COLOR_NAMES, folders as folderStore, libraryPapers, tagNote, useFreshNotes, useNotebookNotes, type Pins } from "@/lib/notebook-store";
import { readPlace, keepPlace } from "@/lib/notebook-place";
import { loadMeanings, type WordMeanings } from "@/lib/word-meanings";

import { FolderHead } from "./folder-head";
import { Close, FilterIcon, FolderIcon, OutlineIcon, PinIcon, Search } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import type { Place } from "./notebook-nodes";
import { TagEditor } from "./note-tags";

export type NotesTab = "all" | "pinned" | "relevant";
const TABS: Array<{ id: NotesTab; label: string }> = [
  { id: "relevant", label: "Relevant" },
  { id: "all", label: "All notes" },
  { id: "pinned", label: "Pinned" },
];

const DATES = [
  { days: 0, label: "Any time" },
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 365, label: "Last year" },
];
/** Notes drawn at once. Thousands would make every key that is typed wait for them. */
const MOST_CARDS = 150;

/** The reader's notes for the research a notebook is part of, beside their writing. */
export function NotesPanel({
  notebookId,
  folderId,
  onMove,
  used,
  pins,
  tab,
  onTab,
  writing,
  asked,
  onAsked,
  onInsert,
  claim,
  onOutline,
  onOpen,
  onError,
}: {
  notebookId: string;
  /** The folder the notebook is in. */
  folderId: string | null;
  /** Choose another one. */
  onMove: () => void;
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
  /** The claim of the argument outline being worked on; null without one. */
  claim: string | null;
  onOutline: (note: ReaderNote, paper: NotePaper | undefined, side: Side) => void;
  onOpen: (place: Place) => void;
  onError: (caught: unknown) => void;
}) {
  useFreshNotes();
  const papers = libraryPapers.use();
  const folders = folderStore.use();
  const family = useMemo(() => folderFamily(folders ?? [], folderId), [folders, folderId]);
  const [ownOnly, setOwnOnly] = useState(() => !!readPlace(notebookId).ownFolder);
  useEffect(() => keepPlace(notebookId, { ownFolder: ownOnly }), [notebookId, ownOnly]);
  const notes = useNotebookNotes(notebookId, folderId, ownOnly);
  // The notebook's own folder comes first.
  const inUse = useMemo(() => {
    const own = family.filter(({ id }) => id === folderId);
    return ownOnly ? own : [...own, ...family.filter(({ id }) => id !== folderId)];
  }, [family, folderId, ownOnly]);
  const [q, setQ] = useState(() => readPlace(notebookId).search ?? "");
  useEffect(() => keepPlace(notebookId, { search: q }), [notebookId, q]);
  const [chosen, setFilterState] = useState(() => readFilter(notebookId));
  const [filtering, setFiltering] = useState(false);
  const [meanings, setMeanings] = useState<WordMeanings | null>(null);
  const [wordsOnly, setWordsOnly] = useState(false);
  const [now] = useState(() => Date.now());
  const id = useId();

  // Fetched once it is of use: the words themselves are found without it.
  const wants = !!q.trim() || tab === "relevant";
  useEffect(() => {
    if (!wants || meanings) return;
    let stopped = false;
    loadMeanings().then((loaded) => !stopped && setMeanings(loaded), () => !stopped && setWordsOnly(true));
    return () => {
      stopped = true;
    };
  }, [wants, meanings]);

  const byId = useMemo(() => new Map<string, NotePaper>((papers ?? []).map((paper) => [paper.id, paper])), [papers]);
  const filter = useMemo(
    () => (papers && folders ? within(chosen, byId, new Set(folderId ? inUse.map(({ id }) => id) : [null])) : chosen),
    [chosen, papers, folders, byId, folderId, inUse],
  );
  const setFilter = (change: Partial<NoteFilter>) => {
    const next = { ...filter, ...change };
    setFilterState(next);
    keepFilter(notebookId, next);
  };
  const context = useMemo(() => ({ papers: byId, folders: folders ?? [], used, now }), [byId, folders, used, now]);
  const pinned = useMemo(() => {
    const known = new Map((notes ?? []).map((note) => [note.id, note]));
    return pins.ids.flatMap((noteId) => known.get(noteId) ?? []);
  }, [notes, pins.ids]);
  const inTab = useMemo(() => (tab === "pinned" ? pinned : (notes ?? [])), [tab, pinned, notes]);
  const filtered = useMemo(
    () => byFolder(filterNotes(inTab, filter, context), byId, inUse.map(({ id }) => id)),
    [inTab, filter, context, byId, inUse],
  );
  const about = useMemo(() => (asked ? { selection: asked, paragraph: "", heading: "", question: "" } : writing), [asked, writing]);
  const found = useMemo(() => searchNotes(filtered, q, byId, meanings), [filtered, q, byId, meanings]);
  const relevant = useMemo(
    () => (tab === "relevant" ? relevantNotes(q.trim() ? [...found.exact, ...found.close] : filtered, about, meanings) : []),
    [tab, q, found, filtered, about, meanings],
  );
  const chips = activeChips(filter, setFilter, { byId, folders: folders ?? [] });
  const listed = `${tab}|${q}|${ownOnly}|${JSON.stringify(filter)}`;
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
      onOutline: (note, side) => onOutline(note, byId.get(note.paper_id), side),
      onOpen: (note) => onOpen({ paperId: note.paper_id, page: note.page_number, quote: note.quote || null }),
      onTag: (tag) => !filter.tags.some((each) => sameTag(each, tag)) && setFilter({ tags: [...filter.tags, tag] }),
    };
  });
  const [actions] = useState<NoteActions>(() => ({
    onPin: (note) => latest.current?.onPin(note),
    onTags: (note, tags) => latest.current?.onTags(note, tags),
    onInsert: (note) => latest.current?.onInsert(note),
    onOutline: (note, side) => latest.current?.onOutline(note, side),
    onOpen: (note) => latest.current?.onOpen(note),
    onTag: (tag) => latest.current?.onTag(tag),
  }));
  const folderOf = (note: ReaderNote) => byId.get(note.paper_id)?.folder_id ?? null;
  const inFolder = useMemo(() => {
    const counts = new Map<string | null, number>();
    for (const note of found.exact) {
      const id = byId.get(note.paper_id)?.folder_id ?? null;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [found, byId]);
  // Where the folders are mixed, each note says which one it is from.
  const card = (note: ReaderNote, why?: string, mixed = true) => (
    <NoteCard
      key={note.id}
      note={note}
      paper={byId.get(note.paper_id)}
      used={used.has(note.id)}
      pinned={pins.has(note.id)}
      why={why}
      folder={mixed && inUse.length > 1 ? inUse.find(({ id }) => id === folderOf(note))?.name : undefined}
      claim={claim}
      actions={actions}
    />
  );

  const where = !folderId ? "in no folder" : ownOnly ? `in ${inUse[0]?.name ?? "this folder"}` : `in ${family[0]?.name ?? "this folder"}`;
  const pinnedElsewhere = notes ? pins.ids.length - pinned.length : 0;

  return (
    <div className="nbNotes">
      <Scope folders={folders} family={family} folderId={folderId} ownOnly={ownOnly} onOwnOnly={setOwnOnly} onMove={onMove} />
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
            folders={inUse.length > 1 ? inUse : []}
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
            {value === "pinned" && !!pinned.length && <span className="foldCount">{pinned.length}</span>}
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
            {relevant.map(({ note, shared, good }, index) => (
              <Fragment key={note.id}>
                {!good && (!index || relevant[index - 1].good) && <p className="nbListHead">{index ? "May also fit" : "Nothing fits closely. These may:"}</p>}
                {card(note, shared.length ? `Shares ${shared.join(", ")}` : "Close in meaning")}
              </Fragment>
            ))}
            {!relevant.length && (
              <p className="nbEmpty" role="status">
                {!meanings && !wordsOnly ? "Looking through your notes…" : nothingRelevant(notes.length, about, !!chips.length || !!q.trim())}{" "}
                {!!notes.length && (
                  <button type="button" className="textButton" onClick={() => onTab("all")}>
                    Show all notes
                  </button>
                )}
              </p>
            )}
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
            {found.exact.slice(0, rows).map((note, index, all) => {
              const from = folderOf(note);
              const starts = inUse.length > 1 && (!index || folderOf(all[index - 1]) !== from);
              return (
                <Fragment key={note.id}>
                  {starts && <FolderHead path={folderPath(family, from)} count={inFolder.get(from) ?? 0} />}
                  {card(note, undefined, false)}
                </Fragment>
              );
            })}
            {found.exact.length > most && rows >= most && (
              <button type="button" className="button small nbMore" onClick={() => setMore({ listed, most: most + MOST_CARDS })}>
                Show {Math.min(MOST_CARDS, found.exact.length - most)} more
              </button>
            )}
            {!!found.close.length && <p className="nbListHead">{found.exact.length ? "Close in meaning" : "None has these words. Close in meaning:"}</p>}
            {found.close.map((note) => card(note))}
            {!found.exact.length && !found.close.length && !(tab === "pinned" && !inTab.length && pinnedElsewhere > 0) && (
              <p className="nbEmpty">
                {inTab.length
                  ? "No note matches."
                  : tab === "pinned"
                    ? "Notes you pin to this notebook are kept here. Your other notebooks have pins of their own. Press the pin on any note, here or while you read."
                    : `Highlights and margin notes on the papers ${where} appear here. Open one and select some text to make the first.`}{" "}
                {!!chips.length && !!inTab.length && (
                  <button type="button" className="textButton" onClick={() => setFilter({ ...NO_FILTER, sort: filter.sort })}>
                    Clear the filters
                  </button>
                )}
              </p>
            )}
            {tab === "pinned" && pinnedElsewhere > 0 && (
              <p className="nbEmpty">
                {pinnedElsewhere}
                {pinned.length ? " more" : ""} pinned {pinnedElsewhere === 1 ? "note is" : "notes are"} on papers that are not {where}.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Which folders the notes are from, and the choice of the notebook's own one alone. */
function Scope({
  folders,
  family,
  folderId,
  ownOnly,
  onOwnOnly,
  onMove,
}: {
  folders: Folder[] | null;
  family: Folder[];
  folderId: string | null;
  ownOnly: boolean;
  onOwnOnly: (ownOnly: boolean) => void;
  onMove: () => void;
}) {
  const own = family.find(({ id }) => id === folderId);
  // Its room is kept while the folders are on their way.
  if (!folders || (folderId && !own)) return <div className="nbScope" />;
  return (
    <div className="nbScope">
      <FolderIcon />
      {!own ? (
        <>
          <span>Papers in no folder</span>
          <button type="button" className="textButton" onClick={onMove} title="Put this notebook in a folder, to write with the notes of its papers">
            Choose a folder
          </button>
        </>
      ) : family.length > 1 ? (
        <select aria-label="Notes from" value={ownOnly ? "own" : "all"} onChange={(event) => onOwnOnly(event.target.value === "own")}>
          <option value="all">All of {family[0].name}</option>
          <option value="own">Only {own.name}</option>
        </select>
      ) : (
        <span>{own.name}</span>
      )}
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
  onOutline: (note: ReaderNote, side: Side) => void;
  onOpen: (note: ReaderNote) => void;
  /** List only the notes with this tag. */
  onTag: (tag: string) => void;
}

const NoteCard = memo(function NoteCard({
  note,
  paper,
  used,
  pinned,
  why,
  folder,
  claim,
  actions,
}: {
  note: ReaderNote;
  paper: NotePaper | undefined;
  used: boolean;
  pinned: boolean;
  /** Why it is listed for what is written. */
  why?: string;
  /** The name of the folder its paper is in. */
  folder?: string;
  claim: string | null;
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
      {why && <p className="nbShared">{why}</p>}
      <p className="nbWhere">
        <button type="button" className="nbSource" onClick={() => actions.onOpen(note)} title={paper ? `Open “${paper.title}” at this passage` : "Open the paper"}>
          {paper ? <MathText text={authorsAndYear(paper.authors.length ? paper.authors : [paper.title], paper.year)} /> : "Open the paper"}, p. {note.page_number}
        </button>
        {folder && (
          <span className="nbFrom">
            <FolderIcon /> {folder}
          </span>
        )}
        {used && <span className="nbUsed">In this notebook</span>}
      </p>
      <footer>
        <TagEditor tags={note.tags} onChange={(tags) => actions.onTags(note, tags)} onPick={actions.onTag} quiet />
        <span className="nbNoteActions">
          {claim !== null && (
            <Menu
              label="Add to the outline"
              title="Add to the outline"
              buttonClassName="iconButton small"
              button={<OutlineIcon />}
              align="end"
              items={[
                { heading: claim ? `“${claim.length > 60 ? `${claim.slice(0, 60).trimEnd()}…` : claim}”` : "Add to the outline" },
                ...SIDE_ORDER.map((side) => ({ label: SIDES[side], onSelect: () => actions.onOutline(note, side) })),
              ]}
            />
          )}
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
}

function activeChips(filter: NoteFilter, onChange: (change: Partial<NoteFilter>) => void, { byId, folders }: Named) {
  const drop = <K extends "papers" | "folders" | "kinds" | "colors" | "tags">(name: K, value: NoteFilter[K][number]) =>
    () => onChange({ [name]: (filter[name] as string[]).filter((each) => each !== value) } as Partial<NoteFilter>);
  return [
    ...filter.folders.map((id) => ({ key: `f${id}`, label: folders.find((folder) => folder.id === id)?.name ?? "Folder", remove: drop("folders", id) })),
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
  onClose,
}: {
  id: string;
  filter: NoteFilter;
  onChange: (change: Partial<NoteFilter>) => void;
  notes: ReaderNote[];
  papers: ReadonlyMap<string, NotePaper>;
  folders: ReadonlyArray<{ id: string; name: string; parent_id: string | null }>;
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
  const toggle = (name: "papers" | "folders" | "kinds" | "colors" | "tags", value: string) => {
    const now = filter[name] as string[];
    const has = now.some((each) => (name === "tags" ? sameTag(each, value) : each === value));
    onChange({ [name]: has ? now.filter((each) => !(name === "tags" ? sameTag(each, value) : each === value)) : [...now, value] } as Partial<NoteFilter>);
  };
  const box = (name: "papers" | "folders", value: string, label: React.ReactNode, aside?: React.ReactNode) => (
    <label key={value} className="nbFilterRow">
      <input type="checkbox" checked={filter[name].includes(value)} onChange={() => toggle(name, value)} />
      <span>{label}</span>
      {aside !== undefined && <span className="foldCount">{aside}</span>}
    </label>
  );
  const pill = (name: "kinds" | "tags", value: string, label: string, times: number, title?: string) => (
    <button key={value} type="button" className="nbPill" title={title} aria-pressed={(filter[name] as string[]).some((each) => sameTag(each, value))} onClick={() => toggle(name, value)}>
      {label} <span className="foldCount">{times}</span>
    </button>
  );
  const matches = (text: string) => !words || text.toLowerCase().includes(words);
  const kinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) counts.set(kindOf(note), (counts.get(kindOf(note)) ?? 0) + 1);
    return counts;
  }, [notes]);
  const shownFolders = folders.filter((folder) => matches(folder.name));
  const shownPapers = [...papers.values()].filter((paper) => noted.has(paper.id) && matches(`${paper.title} ${paper.authors.join(" ")}`));

  return (
    <div className="nbFilterMenu" id={id} ref={root} role="dialog" aria-label="Filter notes" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <fieldset>
        <legend>Source</legend>
        <input type="search" autoFocus value={source} onChange={(event) => setSource(event.target.value)} placeholder="Find a paper or folder" aria-label="Find a source" />
        <div className="nbFilterScroll">
          {!!shownFolders.length && <p>Folders</p>}
          {shownFolders.map((folder) => box("folders", folder.id, folder.name))}
          {!!shownPapers.length && <p>Papers with notes</p>}
          {shownPapers.map((paper) => box("papers", paper.id, <MathText text={paper.title} />, noted.get(paper.id)))}
          {!shownFolders.length && !shownPapers.length && <p>Nothing found.</p>}
        </div>
      </fieldset>
      <fieldset>
        <legend>Type</legend>
        <div className="nbFilterPills">{NOTE_KINDS.map(({ value, label, title }) => pill("kinds", value, label, kinds.get(value) ?? 0, title))}</div>
      </fieldset>
      <fieldset>
        <legend>Tags</legend>
        {tags.length ? (
          <div className="nbFilterPills">{tags.map(([tag, times]) => pill("tags", tag, tag, times))}</div>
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
