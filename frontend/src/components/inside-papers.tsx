"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { fetchPdfAhead } from "@/lib/ahead";
import { client, type LibrarySearch, type PaperSummary, type Passage, type SearchScope } from "@/lib/api";
import { passageHref } from "@/lib/passage-link";
import { Byline, RecordTitle } from "./paper-record";

/** Long enough that a word typed at speed is one search, short enough not to be noticed. */
export const PAUSE = 120;
export const MIN_LETTERS = 2;
const KEPT = 30;
/** The longest text the server searches for. A pasted paragraph is searched by its start. */
export const LONGEST = 200;

/** Past results, so that coming back from a paper shows them at once, scrolled where they were. */
const remembered = new Map<string, LibrarySearch>();

export interface InsideSearch {
  /** The latest results, which may still be those of the text typed before. */
  results: LibrarySearch | null;
  /** The results are for what is typed now. */
  current: boolean;
  error: string | null;
}

/** Search the text of the papers as the reader types. */
export function useInsideSearch(query: string, scope: SearchScope): InsideSearch {
  const text = query.trim().slice(0, LONGEST);
  const wanted = text.length >= MIN_LETTERS ? JSON.stringify([text, scope]) : null;
  const [found, setFound] = useState<{ key: string; results: LibrarySearch } | null>(() => {
    const results = wanted && remembered.get(wanted);
    return results ? { key: wanted, results } : null;
  });
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const [text, where] = JSON.parse(wanted) as [string, SearchScope];
      client.searchInside(text, where, abort.signal).then(
        (results) => {
          remembered.delete(wanted);
          remembered.set(wanted, results);
          if (remembered.size > KEPT) remembered.delete(remembered.keys().next().value!);
          setFound({ key: wanted, results });
          setFailed(null);
        },
        (caught: Error) => {
          if (!abort.signal.aborted) setFailed({ key: wanted, message: caught.message });
        },
      );
    }, PAUSE);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [wanted]);

  return {
    results: wanted ? (found?.results ?? null) : null,
    current: !!wanted && found?.key === wanted,
    error: wanted && failed?.key === wanted ? failed.message : null,
  };
}

const KIND: Record<Passage["kind"], string | null> = {
  text: null,
  reference: "In the references",
  highlight: "Your highlight",
  note: "Your margin note",
  summary: "Your summary",
};

/** The words that were found, in the sentence they are in. */
export function FoundWords({ passage }: { passage: Pick<Passage, "parts" | "cut_start" | "cut_end"> }) {
  return (
    <>
      {passage.cut_start && "… "}
      {passage.parts.map((part, index) => (part.hit ? <mark key={index}>{part.text}</mark> : part.text))}
      {passage.cut_end && " …"}
    </>
  );
}

const MEANING = { definition: "Defines the term", abbreviation: "Gives the abbreviation" };

/** The passages that a search found, under the paper each is from. */
export function InsidePapers({
  search,
  query,
  scope,
  papers,
  libraryQuery,
}: {
  search: InsideSearch;
  query: string;
  scope: SearchScope;
  papers: PaperSummary[];
  /** The library's address, which the reader's back button returns to. */
  libraryQuery: string;
}) {
  const { results, current, error } = search;
  if (error) {
    return (
      <p className="error insideError" role="alert">
        Couldn’t search inside your papers: {error}
      </p>
    );
  }
  if (!results) return null;
  const known = new Map(papers.map((paper) => [paper.id, paper]));
  const shown = results.papers.filter((found) => known.has(found.paper_id));
  if (!shown.length && !results.without_text) return null;
  return (
    <section id="inside-papers" className={`insidePapers ${current ? "" : "stale"}`} aria-labelledby="inside-heading" aria-busy={!current}>
      {shown.length > 0 && (
        <>
          <h2 id="inside-heading">Inside your papers</h2>
          <ol>
            {shown.map((found) => (
              <PaperResult
                key={found.paper_id}
                paper={known.get(found.paper_id)!}
                first={found.passages}
                total={found.total}
                query={query}
                scope={scope}
                libraryQuery={libraryQuery}
              />
            ))}
          </ol>
        </>
      )}
      {results.total_papers > shown.length && shown.length > 0 && (
        <p className="hint">
          These are the {shown.length} best matches of {results.total_papers} papers. Add a word to narrow them down.
        </p>
      )}
      {results.without_text > 0 && (
        <p className="hint">
          {results.without_text === 1 ? "1 paper is" : `${results.without_text} papers are`} not searched inside, as the PDF has no
          text (a scan, for example).
        </p>
      )}
    </section>
  );
}

function PaperResult({
  paper,
  first,
  total,
  query,
  scope,
  libraryQuery,
}: {
  paper: PaperSummary;
  first: Passage[];
  total: number;
  query: string;
  scope: SearchScope;
  libraryQuery: string;
}) {
  // Every passage, once asked for, and the search they were asked for in.
  const [all, setAll] = useState<{ query: string; passages: Passage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = all?.query === query;
  const passages = open ? all.passages : first;

  function showAll() {
    setError(null);
    client.searchInside(query.trim(), { ...scope, paper_id: paper.id }).then(
      (found) => setAll({ query, passages: found.papers[0]?.passages ?? first }),
      (caught: Error) => setError(caught.message),
    );
  }

  return (
    <li onMouseEnter={() => fetchPdfAhead(paper.id)} onFocus={() => fetchPdfAhead(paper.id)}>
      <RecordTitle title={paper.title} paperId={paper.id} />
      <Byline authors={paper.authors} year={paper.year} venue={paper.venue} />
      <ul className="passages">
        {passages.map((passage, index) => (
          <li key={index}>
            <PassageLink passage={passage} href={passageHref(paper.id, passage, libraryQuery)} />
          </li>
        ))}
      </ul>
      {total > first.length && (
        <button className="textButton" aria-expanded={open} onClick={open ? () => setAll(null) : showAll}>
          {open ? "Show fewer" : `Show all ${total} passages`}
        </button>
      )}
      {open && passages.length < total && <span className="hint"> The first {passages.length} are listed.</span>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function PassageLink({ passage, href }: { passage: Passage; href: string }) {
  const label = passage.meaning ? MEANING[passage.meaning] : KIND[passage.kind];
  return (
    <Link className="passage" href={href} prefetch={false}>
      <span className="passagePage">{passage.page_number ? `p. ${passage.page_number}` : ""}</span>
      <span className="passageText">
        {label && <span className="passageLabel">{label}</span>}
        <span className={passage.kind === "note" || passage.kind === "summary" || passage.quote ? "passageOwn" : "passageQuote"}>
          <FoundWords passage={passage} />
        </span>
      </span>
    </Link>
  );
}
