"use client";

import { useEffect, useSyncExternalStore } from "react";

import type { Level, TakePoint } from "@/lib/api";
import { pageLabel } from "@/lib/quotes";
import { comparisons, longEnough, VERDICTS } from "@/lib/take-comparison";
import { useOnReturn } from "@/lib/use-on-return";

import { Citations } from "./citations";
import { Markdown } from "./markdown";
import { WorkProgress } from "./work-progress";

type Jump = (page: number, quote?: string, pageEnd?: number | null) => void;

// Until the first point arrives.
const COMPARE_STEPS = [
  { key: "reading", label: "Reading the paper and your summary", seconds: 3 },
  { key: "comparing", label: "Comparing each statement with the paper", seconds: 6 },
];

/** The reader writes first, then sees where the paper agrees, differs or says more. */
export function CompareTake({ paperId, take, level, onJump }: { paperId: string; take: string; level: Level; onJump: Jump }) {
  const { found, writing, error } = useSyncExternalStore(
    comparisons.subscribe,
    () => comparisons.get(paperId),
    () => comparisons.get(paperId),
  );
  useEffect(() => void comparisons.load(paperId), [paperId]);

  useOnReturn(() => void comparisons.refresh(paperId));

  const ready = longEnough(take);
  const changed = found !== null && found.take !== take.trim();
  const points = writing ?? found?.points ?? [];
  const empty = !writing && found !== null && !found.points.length;

  return (
    <div className="compareTake">
      <div className="compareStart">
        <button
          type="button"
          className="button small"
          disabled={!ready || writing !== null}
          onClick={() => void comparisons.compare(paperId, take, level)}
        >
          {found ? "Compare again" : "Compare with the paper"}
        </button>
        <span className="hint">
          {writing
            ? ""
            : !ready
              ? "Write a sentence or two first, then check it against the paper."
              : changed
                ? "Your summary has changed since this comparison."
                : found
                  ? ""
                  : "See what the paper backs, what it says differently and what you left out."}
        </span>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {VERDICTS.map(({ id, title }) => {
        const group = points.filter((point) => point.verdict === id);
        if (!group.length) return null;
        return (
          <section key={id} className={`comparisonGroup ${id}`} aria-label={title}>
            <h4>{title}</h4>
            <ul>
              {group.map((point, index) => (
                <Point key={index} point={point} onJump={onJump} />
              ))}
            </ul>
          </section>
        );
      })}
      {writing && !writing.length && <WorkProgress steps={COMPARE_STEPS} />}
      {writing && writing.length > 0 && (
        <p className="turnStatus" role="status">
          <span className="spinner" aria-hidden />
          Checking the rest…
        </p>
      )}
      {empty && <p className="hint">Nothing to compare: no point could be matched to a sentence in the paper.</p>}
      {!writing && !!found?.points.length && (
        <p className="hint">
          Compared by AI, which can misjudge. The quotes are the paper&rsquo;s exact words.
          {found.dropped > 0 &&
            ` ${found.dropped} point${found.dropped > 1 ? "s were" : " was"} left out because no matching sentence was found.`}
        </p>
      )}
    </div>
  );
}

function Point({ point, onJump }: { point: TakePoint; onJump: Jump }) {
  const backed = point.verdict === "supported";
  return (
    <li>
      {point.claim && (
        <p className="yourWords">
          {!backed && <span className="visuallyHidden">You wrote: </span>}“{point.claim}”
          {backed &&
            point.citations.map((citation, index) => (
              <button
                key={index}
                className="pageRef"
                onClick={() => onJump(citation.page_number, citation.quote, citation.page_end)}
                title={`Go to: ${citation.quote}`}
              >
                {pageLabel(citation)}
              </button>
            ))}
        </p>
      )}
      {point.text && <Markdown text={point.text} />}
      {!backed && <Citations citations={point.citations} onJump={onJump} />}
    </li>
  );
}
