"use client";

import { useEffect, useRef, useState } from "react";

import { client, type CodeMatch, type CodePlace, type Repository } from "@/lib/api";
import { mainRepositories, readEach } from "@/lib/repositories";

import { CodeMatchItem, RepositoryFacts } from "./code-match";
import { Fold, useOpenFolds } from "./fold";
import { Search } from "./icons";

const FOLD = "paper-code";
const FIRST = 6;

export interface CodeProps {
  repositories: Repository[];
  onRepositories: (change: (now: Repository[]) => Repository[]) => void;
  /** A link was added to the paper or removed. */
  onLinksChanged: () => void;
  /** The paper's headings, once they are known. */
  outline: Array<{ title: string; page: number }> | null;
  /** What to look for in the code: text selected in the paper, or typed here. */
  search: string;
  onSearch: (text: string) => void;
}

/**
 * The paper beside its code: which functions and classes share words with each section, and a search
 * for any passage. Found by their words, without AI. Whether they belong together is for the reader.
 */
export function PaperCodeView({
  paperId,
  repositories,
  onRepositories,
  outline,
  search,
  onSearch,
  onJump,
}: CodeProps & { paperId: string; onJump: (page: number) => void }) {
  const openFolds = useOpenFolds();
  const place = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [places, setPlaces] = useState<{ of: string; found: CodePlace[] } | null>(null);
  const [matches, setMatches] = useState<{ of: string; found: CodeMatch[] } | null>(null);
  const [all, setAll] = useState(false);

  const read = repositories.filter((repository) => repository.code);
  // Asked again when a repository is read, or read anew.
  const version = read.map((repository) => `${repository.url} ${repository.code!.read_at}`).join(" ");
  const searched = `${version} ${search}`;

  useEffect(() => {
    if (!search) return;
    openFolds(FOLD);
    // After the fold has opened, or there is nothing to scroll to yet.
    const frame = requestAnimationFrame(() => place.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [search, openFolds]);

  useEffect(() => {
    if (!version || !outline) return;
    let stale = false;
    client.codePlaces(paperId, outline.slice(0, 200).map(({ title, page }) => ({ title: title.slice(0, 500), page }))).then(
      (found) => !stale && setPlaces({ of: version, found }),
      (caught: Error) => !stale && setError(caught.message),
    );
    return () => {
      stale = true;
    };
  }, [paperId, version, outline]);

  useEffect(() => {
    if (!version || !search) return;
    let stale = false;
    client.findInPaperCode(paperId, search).then(
      (found) => !stale && setMatches({ of: searched, found }),
      (caught: Error) => !stale && setError(caught.message),
    );
    return () => {
      stale = true;
    };
  }, [paperId, version, search, searched]);

  if (!repositories.length) return null;
  const main = mainRepositories(repositories);
  const others = repositories.filter((repository) => !repository.code && (read.length > 0 || !main.includes(repository)));

  async function start(chosen: Repository[], again = false) {
    setError(null);
    const failed = await readEach(chosen, async (repository) => {
      setReading(repository.name);
      const done = await client.readCode(paperId, repository.url, again);
      onRepositories((now) => now.map((one) => (one.url === done.url ? done : one)));
    });
    setReading(null);
    if (failed.length) setError(failed.join(" "));
  }

  const found = matches?.of === searched ? matches.found : null;
  const sections = places?.of === version ? places.found : null;
  return (
    <Fold id={FOLD} title="Paper and code">
      <div ref={place} className="paperCode">
        {!read.length && (
          <>
            <p className="hint">
              {main.length
                ? `See which parts of ${main.map((repository) => repository.name).join(" and ")} may belong to which sections of this paper.`
                : "The paper doesn’t say which of these is its own. Choose one to see which parts may belong to which sections. If its own code is missing, add the link under Code and data."}
              {search && " The text you selected is looked for as well."}
            </p>
            {main.length > 0 && !reading && (
              <button className="button small" onClick={() => void start(main)}>
                Match paper to code
              </button>
            )}
          </>
        )}
        {reading && (
          <p className="turnStatus" role="status">
            <span className="spinner" aria-hidden /> Reading {reading}…
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {read.length > 0 && (
          <>
            <CodeSearch key={search} search={search} onSearch={onSearch} label="Find in this paper's code" />
            {search && (
              <section aria-label="Code that shares words with your search" aria-live="polite">
                {!found && !error && <Looking />}
                {found?.length === 0 && <p className="hint">No code shares words with this. Try the name a programmer would give it.</p>}
                {!!found?.length && (
                  <ul className="codeMatches">
                    {found.map((match) => (
                      <CodeMatchItem key={match.address + match.name} match={match} showRepository={read.length > 1} />
                    ))}
                  </ul>
                )}
              </section>
            )}
            {!search && (
              <section aria-label="Code by section of the paper">
                {!sections && !error && <Looking />}
                {sections?.length === 0 && (
                  <p className="hint">No section shares enough words with the code. Search for a term, or select text in the paper.</p>
                )}
                {(all ? sections : sections?.slice(0, FIRST))?.map((section, at) => (
                  <div key={`${at} ${section.title}`} className="codeSection">
                    <button className="codeHeading" onClick={() => onJump(section.page)}>
                      {section.title} <span className="resourcePage">p. {section.page}</span>
                    </button>
                    <ul className="codeMatches">
                      {section.matches.map((match) => (
                        <CodeMatchItem key={match.address + match.name} match={match} showRepository={read.length > 1} />
                      ))}
                    </ul>
                  </div>
                ))}
                {sections && sections.length > FIRST && (
                  <button className="textButton" onClick={() => setAll(!all)}>
                    {all ? "Show fewer" : `Show all ${sections.length} sections`}
                  </button>
                )}
              </section>
            )}
            <p className="hint">Matched by the words they share, without AI. A match can be wrong, and code named differently is missed.</p>
          </>
        )}

        {(read.length > 0 || others.length > 0) && (
          <ul className="resources" aria-label="Repositories">
            {read.map((repository) => (
              <li key={repository.url}>
                <div className="resourceText">
                  <a href={repository.url} target="_blank" rel="noopener noreferrer">
                    {repository.name}
                  </a>
                  <RepositoryFacts code={repository.code!} />
                  <p className="hint">
                    Read {new Date(repository.code!.read_at).toLocaleDateString()}.{" "}
                    <button className="textButton" disabled={reading !== null} onClick={() => void start([repository], true)}>
                      Get the latest
                    </button>
                  </p>
                </div>
              </li>
            ))}
            {others.map((repository) => (
              <li key={repository.url}>
                <div className="resourceText">
                  <a href={repository.url} target="_blank" rel="noopener noreferrer">
                    {repository.name}
                  </a>
                </div>
                <button className="button small" disabled={reading !== null} onClick={() => void start([repository])}>
                  Read its code
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Fold>
  );
}

export function Looking() {
  return (
    <p className="turnStatus" role="status">
      <span className="spinner" aria-hidden /> Looking through the code…
    </p>
  );
}

/** Looks when Enter is pressed, and shows what is being looked for. */
export function CodeSearch({ search, onSearch, label }: { search: string; onSearch: (text: string) => void; label: string }) {
  const [text, setText] = useState(search);
  return (
    <form
      className="codeSearch"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(text.trim());
      }}
    >
      <Search />
      <input type="search" aria-label={label} placeholder={label} value={text} maxLength={8000} onChange={(event) => setText(event.target.value)} />
      {search && (
        <button type="button" className="textButton" onClick={() => onSearch("")}>
          Clear
        </button>
      )}
    </form>
  );
}
