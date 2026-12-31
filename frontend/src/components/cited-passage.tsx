"use client";

import { useEffect, useState } from "react";

import { client, type CitedPassage } from "@/lib/api";
import type { CitedPlace } from "@/lib/cited-passage";
import { sourceHref } from "@/lib/passage-link";

import { AddCited } from "./add-cited";
import { MathText } from "./math-text";
import { Byline, RecordTitle } from "./paper-record";
import { SourceLink } from "./source-link";

/**
 * A claim beside what the paper it cites says itself. The sentences are the closest in wording,
 * found without AI, and whether they bear the claim out is left to the reader.
 */
export function CitedPassageView({
  citation,
  onAdded,
  onBack,
  backLabel = "Back to chat",
}: {
  citation: CitedPlace;
  /** A cited paper was added to the library. */
  onAdded: () => void;
  onBack: () => void;
  backLabel?: string;
}) {
  // A cited sentence may cite another paper in turn: each step back is kept, to return to.
  const [trail, setTrail] = useState<CitedPlace[]>([citation]);
  const current = trail[trail.length - 1];
  const [found, setFound] = useState<{ of: CitedPlace; answer?: CitedPassage; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stale = false;
    client.citedPassage(current).then(
      (answer) => !stale && setFound({ of: current, answer }),
      (caught: Error) => !stale && setFound({ of: current, error: caught.message }),
    );
    return () => {
      stale = true;
    };
  }, [current, attempt]);
  const shown = found?.of === current ? found : null;
  const answer = shown?.answer;
  const paper = answer?.paper;

  return (
    <div className="connectView citedView">
      <div className="chatHead">
        <button className="textButton" onClick={() => (trail.length > 1 ? setTrail(trail.slice(0, -1)) : onBack())}>
          {trail.length > 1 ? "← Back to the last citation" : `← ${backLabel}`}
        </button>
      </div>
      <div aria-live="polite">
        {!shown && (
          <p className="turnStatus" role="status">
            <span className="spinner" aria-hidden /> Looking in the cited paper…
          </p>
        )}
        {shown?.error && (
          <p className="error" role="alert">
            Couldn&rsquo;t look up this citation: {shown.error}{" "}
            <button className="textButton" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {answer && (
          <>
            <h2>{trail.length > 1 ? "That paper says" : "This paper says"}</h2>
            <blockquote className="citedClaim">
              <MathText text={answer.claim} />
            </blockquote>
            <h2>It cites</h2>
            <RecordTitle title={paper?.title ?? answer.title} paperId={paper?.id} />
            {paper && <Byline authors={paper.authors} year={paper.year} />}
            {!paper && (
              <div className="citedMissing">
                <p className="hint">This paper isn&rsquo;t in your library. Add it to see what it says here.</p>
                <AddCited
                  key={answer.reference}
                  reference={answer.reference}
                  onAdded={() => {
                    onAdded();
                    setAttempt((n) => n + 1);
                  }}
                />
              </div>
            )}
            {paper && answer.passages.length > 0 && (
              <section aria-label="Closest sentences in the cited paper">
                <h2>Closest sentences in it</h2>
                <ul className="passages">
                  {answer.passages.map(({ passage, cites }) => (
                    <li key={`${passage.page_number} ${passage.quote}`}>
                      <SourceLink source={passage} href={sourceHref(passage)} newTab />
                      {cites.length > 0 && (
                        <p className="citedOnward">
                          This sentence cites{" "}
                          {cites.map((work, index) => (
                            <span key={work.reference}>
                              {index > 0 && ", "}
                              <button
                                type="button"
                                className="textButton"
                                title={work.title || work.reference}
                                onClick={() =>
                                  setTrail([...trail, { paperId: paper.id, reference: work.reference, claim: passage.quote.slice(0, 2000) }])
                                }
                              >
                                {[work.byline, work.year].filter(Boolean).join(" ") || work.title}
                              </button>
                            </span>
                          ))}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="hint">
                  Matched by wording, without AI. The paper may make the point elsewhere in other words, so judge for yourself whether
                  these support the claim.
                </p>
              </section>
            )}
            {paper && !answer.passages.length && (
              <section>
                <p className="hint">
                  {paper.has_text
                    ? "No sentence in it is close to this one in wording. It may be cited as a whole, or make the point in other words."
                    : "This PDF is a scan without text, so it can’t be searched. Open it to look for the passage."}
                </p>
                {answer.opening && (
                  <>
                    <h2>How it begins</h2>
                    <p className="citedOpening">
                      <MathText text={answer.opening} />
                    </p>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
