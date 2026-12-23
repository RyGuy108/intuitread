"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { client, type CheckedPaper } from "@/lib/api";
import { refreshPaperTitles } from "@/lib/paper-titles";

import { MathText } from "./math-text";

const SOURCE: Record<string, string> = {
  semantic_scholar: "Semantic Scholar",
  openalex: "OpenAlex",
  arxiv: "arXiv",
};

type AddState = { kind: "adding" } | { kind: "added"; id: string } | { kind: "error"; message: string };

function authorLine(paper: CheckedPaper): string {
  const names = paper.authors.slice(0, 3).join(", ") + (paper.authors.length > 3 ? " et al." : "");
  return [names, paper.year, paper.venue].filter(Boolean).join(" · ");
}

/**
 * Recommended papers in reading order, each with one-click Add. Only papers IntuitRead found a
 * real record for reach this list; the rest are counted underneath.
 */
export function SuggestedPapers({
  papers,
  notFound = [],
  unchecked = [],
  folderId = null,
  onAdded,
  ordered = true,
}: {
  papers: CheckedPaper[];
  notFound?: string[];
  unchecked?: string[];
  folderId?: string | null;
  onAdded?: () => void;
  ordered?: boolean;
}) {
  const [state, setState] = useState<Record<number, AddState>>({});
  const [addingAll, setAddingAll] = useState(false);

  // A new list (a refreshed answer) starts with fresh buttons.
  useEffect(() => setState({}), [papers]);

  const ownedId = (paper: CheckedPaper, index: number) => {
    const current = state[index];
    return current?.kind === "added" ? current.id : paper.library_paper_id;
  };
  const addable = papers
    .map((paper, index) => ({ paper, index }))
    .filter(({ paper, index }) => paper.link && !ownedId(paper, index) && state[index]?.kind !== "adding");

  async function add(paper: CheckedPaper, index: number): Promise<boolean> {
    if (!paper.link) return false;
    setState((s) => ({ ...s, [index]: { kind: "adding" } }));
    try {
      const added = await client.importLink(paper.link, folderId);
      setState((s) => ({ ...s, [index]: { kind: "added", id: added.id } }));
      void refreshPaperTitles();
      return true;
    } catch (caught) {
      setState((s) => ({ ...s, [index]: { kind: "error", message: (caught as Error).message } }));
      return false;
    }
  }

  async function addAll() {
    setAddingAll(true);
    // One at a time: each import downloads a PDF, and arXiv asks for gentle traffic.
    for (const { paper, index } of addable) await add(paper, index);
    setAddingAll(false);
    onAdded?.();
  }

  const dropped = notFound.length + unchecked.length;
  const List = ordered ? "ol" : "ul";
  return (
    <div className="suggestions">
      {papers.length > 0 && (
        <List className="suggestionList">
          {papers.map((paper, index) => {
            const owned = ownedId(paper, index);
            const current = state[index];
            return (
              <li key={`${paper.title}-${index}`} className="suggestion">
                {ordered && (
                  <span className="suggestionNumber" aria-hidden>
                    {index + 1}
                  </span>
                )}
                <div className="suggestionMain">
                  <span className="suggestionTitle">
                    {owned ? (
                      <Link href={`/papers/${owned}`}>
                        <MathText text={paper.title} />
                      </Link>
                    ) : paper.url ? (
                      <a href={paper.url} target="_blank" rel="noreferrer">
                        <MathText text={paper.title} />
                      </a>
                    ) : (
                      <MathText text={paper.title} />
                    )}
                  </span>
                  {authorLine(paper) && <span className="suggestionMeta">{authorLine(paper)}</span>}
                  {paper.retracted && (
                    <span>
                      <span className="pill retracted" title="The journal withdrew this paper. Don&apos;t rely on its findings.">
                        Retracted
                      </span>
                    </span>
                  )}
                  {paper.reason && (
                    <span className="suggestionReason">
                      <MathText text={paper.reason} />
                    </span>
                  )}
                  {current?.kind === "error" && (
                    <span className="error" role="alert">
                      {current.message}
                    </span>
                  )}
                </div>
                <div className="suggestionAction">
                  {owned ? (
                    <Link className="button small" href={`/papers/${owned}`} title="Already in your library">
                      Open
                    </Link>
                  ) : current?.kind === "adding" ? (
                    <span className="status" role="status">
                      <span className="spinner" aria-hidden /> Adding…
                    </span>
                  ) : paper.link ? (
                    <button
                      type="button"
                      className="button small"
                      onClick={async () => {
                        if (await add(paper, index)) onAdded?.();
                      }}
                      title={`Add to your library from ${paper.arxiv_id ? "arXiv" : paper.doi ? "its DOI" : "its open-access PDF"}`}
                    >
                      Add
                    </button>
                  ) : (
                    paper.url && (
                      <a
                        className="button small"
                        href={paper.url}
                        target="_blank"
                        rel="noreferrer"
                        title="No open copy to fetch: download the PDF from the publisher, then upload it"
                      >
                        View
                      </a>
                    )
                  )}
                </div>
              </li>
            );
          })}
        </List>
      )}
      <div className="suggestionFoot">
        {addable.length > 1 && (
          <button type="button" className="button small" disabled={addingAll} onClick={() => void addAll()}>
            {addingAll ? "Adding…" : `Add all ${addable.length}`}
          </button>
        )}
        <span className="hint">
          {papers.length > 0 &&
            `Checked against ${[...new Set(papers.map((p) => SOURCE[p.source]).filter(Boolean))].join(", ") || "your library"}.`}
          {dropped > 0 && (
            <>
              {" "}
              <span title={[...notFound, ...unchecked].join("\n")}>
                {notFound.length > 0 &&
                  `${notFound.length} suggestion${notFound.length > 1 ? "s" : ""} had no matching record and ${notFound.length > 1 ? "were" : "was"} left out.`}
                {unchecked.length > 0 &&
                  ` ${unchecked.length} could not be checked (lookup services unreachable) and ${unchecked.length > 1 ? "were" : "was"} left out.`}
              </span>
            </>
          )}
        </span>
      </div>
    </div>
  );
}
