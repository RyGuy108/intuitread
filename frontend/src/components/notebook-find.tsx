"use client";

import { useEffect, useMemo, useState } from "react";

import { client, type ConnectedPassage, type Nearby, type NotebookPassage } from "@/lib/api";
import { folderFamily } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import { citationsIn } from "@/lib/notebook-citations";
import { clipText, workOf, writeClip, type Clip } from "@/lib/notebook-clips";
import { keyWords, markShared, type Writing } from "@/lib/notebook-notes";
import { plainCitation, type CitationAttrs } from "@/lib/notebook-schema";
import { folders as folderStore, libraryPapers } from "@/lib/notebook-store";
import { keepPlace, readPlace } from "@/lib/notebook-place";
import { pageLabel, shownQuote } from "@/lib/quotes";

import { FolderIcon, Search } from "./icons";
import { MathText } from "./math-text";
import type { Place } from "./notebook-nodes";

/** Long enough that a word typed at speed is one search. */
const PAUSE = 250;
const MIN_LETTERS = 2;
/** The longest text the server takes. */
const LONGEST = 5_000;

interface Found {
  key: string;
  papers: Nearby;
  notebooks: NotebookPassage[];
}

/** Looks in the papers and the other notebooks at once. What was found stays until the next is there. */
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

/**
 * Passages of the reader's papers and of their other notebooks that share words with what they look
 * for or, as long as they type nothing, with what they are writing. No AI is used.
 */
export function NotebookFind({
  notebookId,
  folderId,
  text,
  onText,
  writing,
  onInsert,
  onCite,
  onOpen,
  onNotebook,
}: {
  notebookId: string;
  folderId: string | null;
  text: string;
  onText: (text: string) => void;
  writing: Writing;
  onInsert: (clip: Clip) => void;
  /** Cites a passage after the sentence that is being written. */
  onCite: (cited: Partial<CitationAttrs>) => void;
  onOpen: (place: Place) => void;
  /** Goes to a block of another notebook. */
  onNotebook: (id: string, block: number) => void;
}) {
  const folders = folderStore.use();
  const research = useMemo(() => folderFamily(folders ?? [], folderId)[0], [folders, folderId]);
  const [all, setAll] = useState(() => !!readPlace(notebookId).findAll);
  useEffect(() => keepPlace(notebookId, { findAll: all }), [notebookId, all]);
  const typed = text.trim();
  const about = writing.selection || writing.paragraph || writing.heading || writing.question;
  // A notebook in no folder is part of no research, so nothing says what to leave out.
  const { found, current, error } = useFound(notebookId, typed || about, folderId, all || !folderId);
  const wanted = useMemo(() => keyWords(typed || about), [typed, about]);
  const nothing = found && !found.papers.passages.length && !found.notebooks.length;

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
      <div className="nbSearch" role="search">
        <Search />
        <input
          type="search"
          value={text}
          onChange={(event) => onText(event.target.value)}
          placeholder="Search papers and notebooks"
          aria-label="Search papers and other notebooks"
          onKeyDown={(event) => event.key === "Escape" && onText("")}
        />
      </div>
      <div className="nbFindList" aria-busy={!!(typed || about) && !current && !error}>
        {!typed && about && <p className="nbAbout">For {from(writing)}. Updates when you pause.</p>}
        {!typed && !about && <p className="nbEmpty">Type words to look for in your papers and other notebooks. Or start writing, and passages that go with your paragraph appear here when you pause.</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {nothing && current && (
          <p className="nbEmpty" role="status">
            Nothing in your papers or other notebooks is close to this. They are found by the words they share, so a paper’s own terms find more.
          </p>
        )}
        {!!found?.papers.passages.length && (
          <section aria-label="In your papers">
            <h3 className="findHead">In your papers</h3>
            {found.papers.passages.map((passage) => (
              <PaperPassage key={`${passage.paper_id} ${passage.page_number} ${passage.quote}`} passage={passage} wanted={wanted} onInsert={onInsert} onCite={onCite} onOpen={onOpen} />
            ))}
          </section>
        )}
        {!!found?.notebooks.length && (
          <section aria-label="In your other notebooks">
            <h3 className="findHead">In your other notebooks</h3>
            {found.notebooks.map((passage, index) => (
              <NotebookPart key={`${passage.notebook_id} ${passage.at} ${index}`} passage={passage} wanted={wanted} onInsert={onInsert} onNotebook={onNotebook} />
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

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
  const cites = [...new Set(citationsIn({ type: "doc", content }).map(({ work, page }) => plainCitation({ work: work ?? null, page: page ?? null })))].filter(Boolean);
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
