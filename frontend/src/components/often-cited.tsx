"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { client, type OftenCited, type PaperSummary, type WantedWork } from "@/lib/api";
import { dismissWork, unwanted, workKey } from "@/lib/cited-passage";

import { AddCited } from "./add-cited";
import { MathText } from "./math-text";

const FIRST = 10;

/** The works that the papers here cite again and again and the reader doesn't have. No AI. */
export function OftenCitedPapers({
  folderId,
  papers,
  onAdded,
}: {
  /** Null for the whole library. */
  folderId: string | null;
  papers: PaperSummary[];
  onAdded: () => void;
}) {
  const [found, setFound] = useState<{ folderId: string | null; answer: OftenCited } | null>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>(unwanted);
  // Asked again when papers come or go.
  const held = papers.map((paper) => paper.id).sort().join(" ");
  useEffect(() => {
    if (!held) return;
    let stale = false;
    client.oftenCited(folderId).then(
      (answer) => !stale && setFound({ folderId, answer }),
      () => undefined, // an extra: the library works without it
    );
    return () => {
      stale = true;
    };
  }, [folderId, held]);

  if (!found || found.folderId !== folderId) return null;
  const { answer } = found;
  const works = answer.works.filter((work) => !dismissed.includes(workKey(work)));
  if (!works.length) return null;
  const total = answer.total - (answer.works.length - works.length);
  const unread = answer.papers - answer.with_references;
  const titles = new Map(papers.map((paper) => [paper.id, paper.title]));
  return (
    <section className="duplicatesPanel" aria-label="Works your papers keep citing">
      <div className="duplicatesHead">
        <span>
          {folderId ? "The papers in this folder" : "Your papers"} share {total === 1 ? "a citation to a work" : `citations to ${total} works`} you
          don&rsquo;t have. <OneMore work={works[0]} />
        </span>
        <button className="button small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Close" : total === 1 ? "Show it" : "Show them"}
        </button>
      </div>
      {open && (
        <>
          <ol className="wantedList">
            {(all ? works : works.slice(0, FIRST)).map((work) => (
              <li key={workKey(work)}>
                <div>
                  <span className="recordTitle">
                    <MathText text={work.title} />
                  </span>
                  <span className="recordByline">{[work.byline, work.year && `(${work.year})`].filter(Boolean).join(" ")}</span>
                  <details>
                    <summary>Cited by {work.cited_by.length} of your papers</summary>
                    <ul>
                      {work.cited_by.map((id) => (
                        <li key={id}>
                          <Link href={`/papers/${id}`} prefetch={false}>
                            <MathText text={titles.get(id) ?? "A paper in your library"} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
                <div className="wantedActions">
                  <AddCited reference={work.reference} folderId={folderId} onAdded={onAdded} />
                  <button
                    type="button"
                    className="textButton quiet"
                    onClick={() => {
                      dismissWork(workKey(work));
                      setDismissed((keys) => [...keys, workKey(work)]);
                    }}
                  >
                    Not interested
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {!all && works.length > FIRST && (
            <button className="textButton" onClick={() => setAll(true)}>
              Show {works.length - FIRST} more
            </button>
          )}
          <p className="hint">
            Counted from the reference lists of your own papers, so a work can be missing here if a list was hard to read.
            {unread > 0 && ` ${unread === 1 ? "One paper has" : `${unread} papers have`} no reference list that could be read.`}
          </p>
        </>
      )}
    </section>
  );
}

function OneMore({ work }: { work: WantedWork }) {
  return (
    <>
      {work.cited_by.length} of them cite{" "}
      <strong>
        <MathText text={work.title} />
      </strong>
      .
    </>
  );
}
