import { useId, useState } from "react";

import type { Citation } from "@/lib/api";
import { quotesInBlock, quotesNotShown } from "@/lib/quotes";
import { splitShortVersion } from "@/lib/short-version";

import { Citations } from "./citations";
import { Markdown } from "./markdown";

/**
 * An answer or explanation with the paper's sentences behind it. A sentence the answer writes out
 * itself links to its page there and is not listed again below. A novice's explanation shows its
 * short version until the reader asks for more.
 */
export function Answer({
  text,
  citations,
  onJump,
}: {
  text: string;
  citations: Citation[];
  onJump: (page: number, quote?: string, pageEnd?: number | null) => void;
}) {
  const [more, setMore] = useState(false);
  const id = useId();
  const { short, rest } = splitShortVersion(text);

  const markdown = (part: string) => (
    <Markdown
      text={part}
      renderQuote={(block) => {
        const quoted = quotesInBlock(block, citations);
        return quoted.length ? <Citations citations={quoted} onJump={onJump} /> : null;
      }}
    />
  );

  return (
    <>
      {markdown(short)}
      {rest !== null && (
        <button className="textButton showMore" aria-expanded={more} aria-controls={id} onClick={() => setMore(!more)}>
          {more ? "Show less" : "Show more"}
        </button>
      )}
      {(rest === null || more) && (
        <div id={id}>
          {rest !== null && markdown(rest)}
          <Citations citations={quotesNotShown(text, citations)} onJump={onJump} />
        </div>
      )}
    </>
  );
}
