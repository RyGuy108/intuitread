"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { client, type PaperSummary } from "@/lib/api";
import { summaryLine } from "@/lib/summary-line";
import { ChevronDown } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";

/** The reader's own summary under a paper in the list: its first line, or all of it once clicked. */
export function MySummary({ paper }: { paper: PaperSummary }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={`mySummary ${open ? "open" : ""}`}>
      <button
        type="button"
        className="mySummaryLine"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={open ? "Close my summary" : "Read my summary"}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown />
        <span className="mySummaryLabel">My summary</span>
        {!open && (
          <span className="mySummaryStart">
            <MathText text={summaryLine(paper.summary_start)} />
          </span>
        )}
      </button>
      {/* Read again when the paper changes, in another window for example. */}
      {open && <WholeSummary key={paper.updated_at} id={id} paper={paper} />}
    </div>
  );
}

function WholeSummary({ id, paper }: { id: string; paper: PaperSummary }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    client.paper(paper.id).then(
      (found) => !gone && setText(found.summary),
      (caught: Error) => !gone && setError(caught.message),
    );
    return () => {
      gone = true;
    };
  }, [paper.id]);
  return (
    <div id={id} className="mySummaryText">
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : text === null ? (
        <p className="hint" role="status">
          Loading…
        </p>
      ) : (
        <Markdown text={text} />
      )}
      <Link className="textButton" href={`/papers/${paper.id}?summary=1`} aria-label={`Edit my summary of ${paper.title} in the paper`}>
        Edit in the paper
      </Link>
    </div>
  );
}
