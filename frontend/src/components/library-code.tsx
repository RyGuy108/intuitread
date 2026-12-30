"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { client, type CodeMatch, type PaperCode, type PaperSummary } from "@/lib/api";
import { mainRepositories, readEach } from "@/lib/repositories";

import { CodeMatchItem, RepositoryFacts } from "./code-match";
import { MathText } from "./math-text";
import { CodeSearch, Looking } from "./paper-code";

/** The code of all the papers here in one place, with one search across it. No AI. */
export function LibraryCode({
  folderId,
  papers,
}: {
  /** Null for the whole library. */
  folderId: string | null;
  papers: PaperSummary[];
}) {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [listed, setListed] = useState<{ of: string; papers: PaperCode[] } | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<{ of: string; found: CodeMatch[] } | null>(null);
  // Asked again when papers come or go.
  const held = papers.map((paper) => paper.id).sort().join(" ");

  useEffect(() => {
    if (!held) return;
    let stale = false;
    client.papersWithCode(folderId).then(
      (found) => !stale && setCount(found),
      () => undefined, // an extra: the library works without it
    );
    return () => {
      stale = true;
    };
  }, [folderId, held]);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    client.libraryCode(folderId).then(
      (found) => !stale && setListed({ of: held, papers: found }),
      (caught: Error) => !stale && setError(caught.message),
    );
    return () => {
      stale = true;
    };
  }, [open, folderId, held]);

  const shown = listed?.of === held ? listed.papers : null;
  const read = shown?.flatMap((paper) => paper.repositories).filter((repository) => repository.code) ?? [];
  const version = read.map((repository) => `${repository.url} ${repository.code!.read_at}`).join(" ");
  const searched = `${version} ${search}`;
  useEffect(() => {
    if (!version || !search) return;
    let stale = false;
    client.findInLibraryCode(folderId, search).then(
      (found) => !stale && setMatches({ of: searched, found }),
      (caught: Error) => !stale && setError(caught.message),
    );
    return () => {
      stale = true;
    };
  }, [folderId, version, search, searched]);

  if (!held || !count) return null;

  async function start(chosen: PaperCode[]) {
    setError(null);
    const failed: string[] = [];
    for (const { paper_id, repositories } of chosen) {
      failed.push(
        ...(await readEach(repositories, async (repository) => {
          setReading(repository.name);
          const done = await client.readCode(paper_id, repository.url);
          setListed((now) =>
            now && {
              ...now,
              papers: now.papers.map((paper) => ({
                ...paper,
                // Two papers may share a repository.
                repositories: paper.repositories.map((one) => (one.url === done.url ? { ...one, code: done.code } : one)),
              })),
            },
          );
        })),
      );
    }
    setReading(null);
    if (failed.length) setError(failed.join(" "));
  }

  const unread = (shown ?? [])
    .map((paper) => ({ ...paper, repositories: mainRepositories(paper.repositories).filter((repository) => !repository.code) }))
    .filter((paper) => paper.repositories.length);
  const waiting = new Set(unread.flatMap((paper) => paper.repositories.map((repository) => repository.url))).size;
  const found = matches?.of === searched ? matches.found : null;
  const groups = new Map<string, CodeMatch[]>();
  for (const match of found ?? []) groups.set(match.url, [...(groups.get(match.url) ?? []), match]);

  return (
    <section className="duplicatesPanel" aria-label="Code behind these papers">
      <div className="duplicatesHead">
        <span>
          {count === 1 ? "One paper" : `${count} papers`} {folderId ? "in this folder" : "in your library"}{" "}
          {count === 1 ? "names" : "name"} code on GitHub or GitLab.
        </span>
        <button className="button small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Close" : "Show the code"}
        </button>
      </div>
      {open && (
        <div className="libraryCode">
          {!shown && !error && (
            <p className="turnStatus" role="status">
              <span className="spinner" aria-hidden /> Finding the repositories in these papers…
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {shown?.length === 0 && <p className="hint">These papers name code only in their references.</p>}
          {waiting > 0 && !reading && (
            <button className="button small" onClick={() => void start(unread)}>
              Read the code of {waiting === 1 ? "one repository" : `${waiting} repositories`}
            </button>
          )}
          {reading && (
            <p className="turnStatus" role="status">
              <span className="spinner" aria-hidden /> Reading {reading}…
            </p>
          )}
          {read.length > 0 && <CodeSearch key={search} search={search} onSearch={setSearch} label="Find in all this code" />}
          {search && read.length > 0 ? (
            <div aria-live="polite">
              {!found && !error && <Looking />}
              {found?.length === 0 && <p className="hint">No code shares words with this. Try the name a programmer would give it.</p>}
              {[...groups].map(([url, inOne]) => (
                <div key={url} className="codeSection">
                  <h3 className="codeRepository">{inOne[0].repository}</h3>
                  <PaperNames papers={shown!.filter((paper) => paper.repositories.some((repository) => repository.url === url))} />
                  <ul className="codeMatches">
                    {inOne.map((match) => (
                      <CodeMatchItem key={match.address + match.name} match={match} />
                    ))}
                  </ul>
                </div>
              ))}
              {!!found?.length && <p className="hint">Matched by the words they share, without AI, so code named differently is missed.</p>}
            </div>
          ) : (
            shown?.map((paper) => (
              <div key={paper.paper_id} className="codeSection">
                <PaperNames papers={[paper]} />
                <ul className="resources">
                  {paper.repositories.map((repository) => (
                    <li key={repository.url}>
                      <div className="resourceText">
                        <a href={repository.url} target="_blank" rel="noopener noreferrer">
                          {repository.name}
                        </a>
                        {repository.code && <RepositoryFacts code={repository.code} />}
                      </div>
                      {!repository.code && (
                        <button
                          className="button small"
                          disabled={reading !== null}
                          onClick={() => void start([{ ...paper, repositories: [repository] }])}
                        >
                          Read its code
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

function PaperNames({ papers }: { papers: PaperCode[] }) {
  return papers.map((paper) => (
    <Link key={paper.paper_id} className="recordTitle" href={`/papers/${paper.paper_id}`} prefetch={false}>
      <MathText text={paper.title} />
    </Link>
  ));
}
