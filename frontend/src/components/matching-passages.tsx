"use client";

import { useEffect, useState } from "react";

import { client, type PaperPassage } from "@/lib/api";
import { clip, worthLookingUp } from "@/lib/passages-first";

/** The paper's own passages that match a question being typed, so a reader can go there instead of asking. */
export function MatchingPassages({
  paperId,
  question,
  onJump,
}: {
  paperId: string;
  question: string;
  onJump: (page: number, quote?: string) => void;
}) {
  const [found, setFound] = useState<{ question: string; passages: PaperPassage[] } | null>(null);
  const text = question.trim();
  const look = worthLookingUp(text);

  useEffect(() => {
    if (!look) return;
    let stopped = false;
    const timer = window.setTimeout(() => {
      client.passages(paperId, text.slice(0, 1000)).then(
        (passages) => !stopped && setFound({ question: text, passages }),
        () => undefined, // the question can still be asked
      );
    }, 350);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [paperId, text, look]);

  if (!look || !found?.passages.length) return null;
  return (
    <div className="matchingPassages">
      <p className="hint">In the paper, without asking the AI:</p>
      <ul>
        {found.passages.map((passage, index) => (
          <li key={index}>
            <button type="button" onClick={() => onJump(passage.page_number, passage.text)}>
              <span>Page {passage.page_number}</span> {clip(passage.text, 150)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
