"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { client, type ConnectedPassage, type Nearby, type NotebookMatch, type NotebookMatches, type NotebookPassage, type PaperPassages, type Passage } from "@/lib/api";
import { isComposing } from "@/lib/composing";
import { folderFamily } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import { citationsIn } from "@/lib/notebook-citations";
import { clipText, noteClip, workOf, writeClip, type Clip } from "@/lib/notebook-clips";
import { keyWords, markShared, type Writing } from "@/lib/notebook-notes";
import { plainCitation, type CitationAttrs } from "@/lib/notebook-schema";
import { folders as folderStore, libraryPapers, readerNotes } from "@/lib/notebook-store";
import { keepPlace, readPlace } from "@/lib/notebook-place";
import { pageLabel, shownQuote } from "@/lib/quotes";

import { quoteOf } from "./find-panel";
import { FolderIcon, Plus, QuoteIcon, Search } from "./icons";
import { FoundWords, LONGEST as LONGEST_WORDS, MIN_LETTERS, PAUSE as TYPING_PAUSE, useInsideSearch } from "./inside-papers";
import { MathText } from "./math-text";
import type { Place } from "./notebook-nodes";

/** Long enough that a word typed at speed is one search. */
const PAUSE = 250;
/** The longest text the server takes. */
const LONGEST = 5_000;

interface Found {
  key: string;
  papers: Nearby;
  notebooks: NotebookPassage[];
}

/** What is close to a text: passages of the papers and the other notebooks that share its words. What was found stays until the next is there. */
function useFound(notebookId: string, text: string, folderId: string | null, everywhere: boolean) {
  const words = text.trim().slice(0, LONGEST);
  const wanted = words.length >= MIN_LETTERS ? JSON.stringify([notebookId, words, everywhere ? null : folderId, everywhere]) : null;
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let stopped = false;
    const timer = setTimeout(() => {
      const [id, words, within, all] = JSON.parse(wanted) as [string, string, string | null, boolean];
      Promise.all([client.findSources(words, within), client.findInNotebooks(id, words, all)]).then(
        ([papers, notebooks]) => !stopped && setFound({ key: wanted, papers, notebooks }),
        (caught: Error) => !stopped && setFailed({ key: wanted, message: caught.message }),
      );
    }, PAUSE);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [wanted]);
  return {
    found: wanted ? found : null,
    current: !!wanted && found?.key === wanted,
    error: wanted && found?.key !== wanted && failed?.key === wanted ? failed.message : null,
  };
}

/** The places in the notebooks that have every word typed. */
function useNotebookSearch(notebookId: string, text: string, everywhere: boolean, revision: number) {
  const words = text.trim().slice(0, LONGEST_WORDS);
  const wanted = words.length >= MIN_LETTERS ? JSON.stringify([notebookId, words, everywhere, revision]) : null;
  const [found, setFound] = useState<{ key: string; notebooks: NotebookMatches[] } | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const [id, words, all] = JSON.parse(wanted) as [string, string, boolean];
      client.searchNotebooks(id, words, all, abort.signal).then(
        (notebooks) => setFound({ key: wanted, notebooks }),
        (caught: Error) => !abort.signal.aborted && setFailed({ key: wanted, message: caught.message }),
      );
    }, TYPING_PAUSE);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [wanted]);
  return {
    notebooks: wanted ? (found?.notebooks ?? null) : null,
    current: !!wanted && found?.key === wanted,
    error: wanted && found?.key !== wanted && failed?.key === wanted ? failed.message : null,
  };
}

type Kind = "all" | "papers" | "notes" | "notebooks";
/** Places of one paper or notebook that are listed until the rest is asked for. */
const FIRST = 3;

interface Uses {
  onInsert: (clip: Clip) => void;
  /** Cites a passage after the sentence that is being written. */
  onCite: (cited: Partial<CitationAttrs>) => void;
  onOpen: (place: Place) => void;
  /** Goes to a block of this or another notebook. */
  onNotebook: (id: string, block: number) => void;
}

/**
 * Find in everything the reader has for what they write, as Find in a paper: each place with the
 * words that are typed, apart for papers, notes and notebooks. As long as they type nothing it
 * lists passages close to what they are writing. Neither uses AI; "Find answers" does.
 */
export function NotebookFind({
  notebookId,
  folderId,
  text,
  onText,
  writing,
  revision,
  onReplace,
  onAsk,
  ...uses
}: Uses & {
  notebookId: string;
  folderId: string | null;
  text: string;
  onText: (text: string) => void;
  writing: Writing;
  /** Of this notebook as it was last saved: with a new one it is searched again. */
  revision: number;
  /** Opens find and replace in the writing. */
  onReplace: (words: string) => void;
  onAsk: (question: string) => void;
}) {
  const folders = folderStore.use();
  const research = useMemo(() => folderFamily(folders ?? [], folderId)[0], [folders, folderId]);
  const [all, setAll] = useState(() => !!readPlace(notebookId).findAll);
  useEffect(() => keepPlace(notebookId, { findAll: all }), [notebookId, all]);
  const [kind, setKind] = useState<Kind>("all");
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.select(), []);

  const typed = text.trim();
  const about = writing.selection || writing.paragraph || writing.heading || writing.question;
  // A notebook in no folder is part of no research, so nothing says what to leave out.
  const everywhere = all || !folderId;
  // Until the folders are known, a search would be of every one of them.
  const ready = everywhere || !!research;
  const scope = everywhere ? {} : { folder_id: research?.id };
  const searched = ready ? text : "";
  const papers = useInsideSearch(searched, { ...scope, own: false });
  const notes = useInsideSearch(searched, { ...scope, own: true });
  const written = useNotebookSearch(notebookId, searched, everywhere, revision);
  const here = written.notebooks?.find((each) => each.notebook_id === notebookId);
  const others = written.notebooks?.filter((each) => each.notebook_id !== notebookId) ?? [];

  const count = (found: Array<{ total: number }>) => found.reduce((sum, each) => sum + each.total, 0);
  const counts = {
    papers: count(papers.results?.papers ?? []),
    notes: count(notes.results?.papers ?? []),
    notebooks: count(written.notebooks ?? []),
  };
  const total = counts.papers + counts.notes + counts.notebooks;
  const current = papers.current && notes.current && written.current;
  const error = papers.error ?? notes.error ?? written.error;
  const none = typed.length >= MIN_LETTERS && current && !total;
  // With nothing typed, what goes with the writing; with words that stand nowhere, what is close.
  const close = useFound(notebookId, typed ? (none ? typed : "") : about, folderId, everywhere);
  const shows = (each: Kind) => kind === "all" || kind === each;
  const more = (papers.results?.total_papers ?? 0) - (papers.results?.papers.length ?? 0);

  return (
    <div className="nbFindAll">
      {research && (
        <div className="nbScope">
          <FolderIcon />
          <select aria-label="Look in" value={all ? "all" : "own"} onChange={(event) => setAll(event.target.value === "all")}>
            <option value="own">All of {research.name}</option>
            <option value="all">All folders</option>
          </select>
        </div>
      )}
      <form
        className="findForm"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed) onAsk(typed);
        }}
      >
        <label className="searchField">
          <Search />
          <span className="visuallyHidden">Find in your papers, notes and notebooks</span>
          <input
            ref={box}
            type="search"
            placeholder="A word, or a question"
            maxLength={1000}
            value={text}
            onChange={(event) => onText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onText("");
              if (event.key === "Enter" && isComposing(event)) event.preventDefault();
            }}
          />
        </label>
        <button type="submit" className="button primary" disabled={!typed} title="Answers this from your papers and notes, with the exact sentences, under Ask (Enter). Uses AI.">
          Find answers
        </button>
      </form>
      {!!typed && total > 0 && (
        <div className="findKinds" role="group" aria-label="Show">
          {(
            [
              ["all", "All", total],
              ["papers", "Papers", counts.papers],
              ["notes", "Notes", counts.notes],
              ["notebooks", "Notebooks", counts.notebooks],
            ] as Array<[Kind, string, number]>
          ).map(([value, label, many]) => (
            <button key={value} type="button" aria-pressed={kind === value} disabled={!many && kind !== value} onClick={() => setKind(value)}>
              {label} <span>{many}</span>
            </button>
          ))}
        </div>
      )}
      <div className="nbFindList" aria-busy={typed ? !current && !error : !!about && !close.current && !close.error}>
        {(error ?? close.error) && (
          <p className="error" role="alert">
            {error ?? close.error}
          </p>
        )}
        {typed ? (
          <>
            {here && shows("notebooks") && (
              <section aria-label="In this notebook">
                <div className="findHeadRow">
                  <h3 className="findHead">
                    In this notebook <span className="headingCount">{here.total}</span>
                  </h3>
                  <button type="button" className="textButton" onClick={() => onReplace(typed)} title="Find and replace in your writing">
                    Replace…
                  </button>
                </div>
                <Places key={typed} total={here.total} places={here.matches.map((match) => <NotebookPlace key={`${match.at} ${match.text}`} match={match} id={notebookId} {...uses} own />)} />
              </section>
            )}
            {counts.papers > 0 && shows("papers") && (
              <section aria-label="In your papers">
                <h3 className="findHead">
                  In your papers <span className="headingCount">{counts.papers}</span>
                </h3>
                {papers.results!.papers.map((found) => (
                  <PaperPlaces key={`${found.paper_id} ${typed}`} found={found} words={typed} own={false} {...uses} />
                ))}
                {more > 0 && <p className="hint">In {more} more papers. Add a word to narrow them down.</p>}
              </section>
            )}
            {counts.notes > 0 && shows("notes") && (
              <section aria-label="In your notes">
                <h3 className="findHead">
                  In your notes and highlights <span className="headingCount">{counts.notes}</span>
                </h3>
                {notes.results!.papers.map((found) => (
                  <PaperPlaces key={`${found.paper_id} ${typed}`} found={found} words={typed} own {...uses} />
                ))}
              </section>
            )}
            {!!others.length && shows("notebooks") && (
              <section aria-label="In your other notebooks">
                <h3 className="findHead">
                  In your other notebooks <span className="headingCount">{count(others)}</span>
                </h3>
                {others.map((found) => (
                  <div key={`${found.notebook_id} ${typed}`} className="findGroup">
                    <h4>{found.notebook_title.trim() || "Untitled notebook"}</h4>
                    <Places total={found.total} places={found.matches.map((match) => <NotebookPlace key={`${match.at} ${match.text}`} match={match} id={found.notebook_id} {...uses} />)} />
                  </div>
                ))}
              </section>
            )}
            {none && (
              <p className="nbEmpty" role="status">
                Nothing has {/\s/.test(typed) ? "all of these words" : "this word"}. “Find answers” looks for what they mean.
              </p>
            )}
            {none && <Close found={close.found} text={typed} {...uses} />}
          </>
        ) : about ? (
          <>
            <p className="nbAbout">Close to {from(writing)}. Updates when you pause.</p>
            <Close found={close.found} text={about} {...uses} />
            {close.found && close.current && !close.found.papers.passages.length && !close.found.notebooks.length && (
              <p className="nbEmpty" role="status">
                Nothing yet. Type a word to see each place it is used in your papers, notes and notebooks.
              </p>
            )}
          </>
        ) : (
          <p className="nbEmpty">Type a word to see each place it is used in your papers, notes and notebooks. Ask a question to get an answer from them, with the exact sentences.</p>
        )}
      </div>
    </div>
  );
}

/** The first places, with the rest a click away. */
function Places({ places, total, onAll }: { places: React.ReactNode[]; total: number; /** Gets those that are not here yet. */ onAll?: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <ul className="findWords">{open ? places : places.slice(0, FIRST)}</ul>
      {total > FIRST && (
        <button
          type="button"
          className="textButton findAll"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            setError(null);
            if (!open) onAll?.().catch((caught: Error) => setError(caught.message));
          }}
        >
          {open ? "Show fewer" : `Show all ${total}`}
        </button>
      )}
      {open && places.length < total && places.length > FIRST && <span className="hint"> The first {places.length} are listed.</span>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** What one paper says with the words, or what the reader wrote and marked in it. */
function PaperPlaces({ found, words, own, onInsert, onCite, onOpen }: Uses & { found: PaperPassages; words: string; own: boolean }) {
  const paper = libraryPapers.use()?.find(({ id }) => id === found.paper_id);
  const [every, setEvery] = useState<Passage[] | null>(null);
  const work = workOf(paper as Parameters<typeof workOf>[0]);
  const paperId = found.paper_id;
  return (
    <div className="findGroup">
      <h4>
        <MathText text={paper?.title ?? "A paper"} />
        {paper && !!paper.authors.length && (
          <small>
            <MathText text={authorsAndYear(paper.authors, paper.year)} />
          </small>
        )}
      </h4>
      <Places
        total={found.total}
        onAll={async () => {
          if (every || found.passages.length >= found.total) return;
          const { papers } = await client.searchInside(words, { paper_id: paperId, own });
          setEvery(papers[0]?.passages ?? found.passages);
        }}
        places={(every ?? found.passages).map((passage, index) => (
          <PaperPlace key={index} passage={passage} paperId={paperId} work={work} onInsert={onInsert} onCite={onCite} onOpen={onOpen} />
        ))}
      />
    </div>
  );
}

const SAID: Record<Passage["kind"], string | null> = { text: null, reference: "Reference", highlight: null, note: "Margin note", summary: null };

function PaperPlace({ passage, paperId, work, onInsert, onCite, onOpen }: Omit<Uses, "onNotebook"> & { passage: Passage; paperId: string; work: ReturnType<typeof workOf> }) {
  const note = readerNotes.use()?.find(({ id }) => id === passage.note_id);
  const page = passage.page_number;
  const quote = quoteOf(passage);
  // A reference names a work of others, so it is no passage to quote.
  const quotes = passage.kind === "text" && !!page && !!quote;
  const clip: Clip | null = !work ? null : note ? noteClip(note, work) : quotes ? { type: "passage", paperId, page, pageEnd: null, quote, color: null, noteId: null, noteKind: null, work } : null;
  return (
    <li draggable={!!clip} onDragStart={(event) => clip && drag(event, clip, plainCitation({ work, page }))}>
      <button type="button" disabled={!page} onClick={() => page && onOpen({ paperId, page, quote: quote ?? null })} title="Open the paper at this place">
        <span className="findPage">{page ? `p. ${page}` : "—"}</span>
        <span>
          {SAID[passage.kind] && <em>{SAID[passage.kind]}: </em>}
          <FoundWords passage={passage} />
          {passage.quote && <small className="findOn">On “{shownQuote(passage.quote)}”</small>}
        </span>
      </button>
      {clip && (
        <span className="findUse">
          {quotes && (
            <button type="button" className="iconButton small" onClick={() => onCite({ paperId, page, pageEnd: null, quote, work })} aria-label="Cite" title="Cite it after the sentence you are in">
              <QuoteIcon />
            </button>
          )}
          <button type="button" className="iconButton small" onClick={() => onInsert(clip)} aria-label={quotes ? "Insert quote" : "Insert note"} title={`Put the ${quotes ? "quotation" : "note"} and its citation where you are writing, or drag it there`}>
            <Plus />
          </button>
        </span>
      )}
    </li>
  );
}

function NotebookPlace({ match, id, own = false, onInsert, onNotebook }: Uses & { match: NotebookMatch; id: string; /** It is in the notebook that is open. */ own?: boolean }) {
  const clip: Clip = { type: "writing", text: match.text, content: match.content };
  return (
    <li draggable={!own} onDragStart={(event) => !own && drag(event, clip, citesOf(match.content).join(" "))}>
      <button type="button" onClick={() => onNotebook(id, match.at)} title="Go to this place">
        <span>
          <FoundWords passage={match} />
        </span>
      </button>
      {!own && (
        <span className="findUse">
          <button type="button" className="iconButton small" onClick={() => onInsert(clip)} aria-label="Insert" title="Copy it, with its citations, to where you are writing, or drag it there">
            <Plus />
          </button>
        </span>
      )}
    </li>
  );
}

/** Passages that share words with a text, without having all of them. */
function Close({ found, text, onInsert, onCite, onOpen, onNotebook }: Uses & { found: Found | null; text: string }) {
  const wanted = useMemo(() => keyWords(text), [text]);
  return (
    <>
      {!!found?.papers.passages.length && (
        <section aria-label="Close passages in your papers">
          <h3 className="findHead">Close to it in your papers</h3>
          {found.papers.passages.map((passage) => (
            <PaperPassage key={`${passage.paper_id} ${passage.page_number} ${passage.quote}`} passage={passage} wanted={wanted} onInsert={onInsert} onCite={onCite} onOpen={onOpen} />
          ))}
        </section>
      )}
      {!!found?.notebooks.length && (
        <section aria-label="Close passages in your other notebooks">
          <h3 className="findHead">Close to it in your other notebooks</h3>
          {found.notebooks.map((passage, index) => (
            <NotebookPart key={`${passage.notebook_id} ${passage.at} ${index}`} passage={passage} wanted={wanted} onInsert={onInsert} onNotebook={onNotebook} />
          ))}
        </section>
      )}
    </>
  );
}

const citesOf = (content: NotebookMatch["content"]) => [...new Set(citationsIn({ type: "doc", content }).map(({ work, page }) => plainCitation({ work: work ?? null, page: page ?? null })))].filter(Boolean);

const from = (writing: Writing) =>
  writing.selection ? "the words you selected" : writing.paragraph ? "the paragraph you’re writing" : writing.heading ? "this section’s heading" : "your research question";

function Marked({ text, wanted }: { text: string; wanted: ReadonlyMap<string, string> }) {
  return markShared(text, wanted).map((part, at) => (part.hit ? <mark key={at}>{part.text}</mark> : part.text));
}

function PaperPassage({
  passage,
  wanted,
  onInsert,
  onCite,
  onOpen,
}: {
  passage: ConnectedPassage;
  wanted: ReadonlyMap<string, string>;
  onInsert: (clip: Clip) => void;
  onCite: (cited: Partial<CitationAttrs>) => void;
  onOpen: (place: Place) => void;
}) {
  const paper = libraryPapers.use()?.find(({ id }) => id === passage.paper_id);
  const { paper_id: paperId, quote } = passage;
  const page = passage.page_number ?? 1;
  const pageEnd = passage.page_end && passage.page_end !== page ? passage.page_end : null;
  const work = workOf(paper as Parameters<typeof workOf>[0]);
  const clip: Clip = { type: "passage", paperId, page, pageEnd, quote, color: null, noteId: null, noteKind: null, work };
  return (
    <article className="nbNote" draggable={!!work} onDragStart={(event) => drag(event, clip, plainCitation({ work, page }))}>
      <blockquote>
        <Marked text={shownQuote(quote)} wanted={wanted} />
      </blockquote>
      <p className="nbWhere">
        <button type="button" className="nbSource" onClick={() => onOpen({ paperId, page, quote })} title={`Open “${passage.title}” at this passage`}>
          <MathText text={authorsAndYear(passage.authors.length ? passage.authors : [passage.title], passage.year)} />, {pageLabel({ page_number: page, page_end: pageEnd, quote })}
        </button>
      </p>
      <p className="nbFindTitle">
        <MathText text={passage.title} />
      </p>
      <footer className="nbFindActions">
        {/* Without the paper's details the citation would have no names in it. */}
        <button type="button" className="button small" disabled={!work} onClick={() => onCite({ paperId, page, pageEnd, quote, work })} title="Cite it after the sentence you are in">
          Cite
        </button>
        <button type="button" className="button small" disabled={!work} onClick={() => onInsert(clip)} title="Put the quotation and its citation where you are writing, or drag it there">
          Insert quote
        </button>
      </footer>
    </article>
  );
}

function NotebookPart({ passage, wanted, onInsert, onNotebook }: { passage: NotebookPassage; wanted: ReadonlyMap<string, string>; onInsert: (clip: Clip) => void; onNotebook: (id: string, block: number) => void }) {
  const { content } = passage;
  // Where its citations stood there is a space too many.
  const text = passage.text.replace(/\s+(?=[.,;:!?)])/g, "");
  const title = passage.notebook_title.trim() || "Untitled notebook";
  const cites = citesOf(content);
  const clip: Clip = { type: "writing", text, content };
  return (
    <article className="nbNote" draggable onDragStart={(event) => drag(event, clip, cites.join(" "))}>
      <p className="nbFindText">
        <Marked text={text.length > 420 ? `${text.slice(0, 400).trimEnd()}…` : text} wanted={wanted} />
      </p>
      {!!cites.length && <p className="nbFindTitle">Cites {cites.join(" ")}</p>}
      <p className="nbWhere">
        <button type="button" className="nbSource" onClick={() => onNotebook(passage.notebook_id, passage.at)} title={`Go to this place in “${title}”`}>
          {title}
        </button>
      </p>
      <footer className="nbFindActions">
        <button type="button" className="button small" onClick={() => onInsert(clip)} title="Copy it, with its citations, to where you are writing, or drag it there">
          Insert
        </button>
      </footer>
    </article>
  );
}

function drag(event: React.DragEvent, clip: Clip, citation: string) {
  writeClip(event.dataTransfer, clip, clipText(clip, citation));
  event.dataTransfer.effectAllowed = "copy";
}
