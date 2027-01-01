"use client";

import { useEffect, useMemo, useRef } from "react";

import type { ChatMessage, Citation, Passage } from "@/lib/api";
import { isComposing } from "@/lib/composing";
import { pageLabel, shownQuote } from "@/lib/quotes";

import { NoAnswer, SavedAnswer, StandIn, useCopy } from "./answer-parts";
import { ConfirmButton } from "./inline-controls";
import { ArrowRight, Check, Copy, Search } from "./icons";
import { useInsideSearch } from "./inside-papers";
import { WorkProgress } from "./work-progress";

/** A search that is still running, with the sentences it has found so far. */
export interface Finding {
  id: number;
  question: string;
  quotes: Citation[];
}

type Jump = (page: number, quote?: string, pageEnd?: number | null) => void;

const EXAMPLES = ["How is the main result measured?", "What do the authors say are the limits?", "Which data was used?"];
const KIND: Record<Passage["kind"], string | null> = { text: null, reference: "Reference", highlight: "Your highlight", note: "Your note", summary: "Your summary" };

function QuoteCards({
  citations,
  onJump,
  onFollowUp,
  more = false,
}: {
  citations: Citation[];
  onJump: Jump;
  onFollowUp?: () => void;
  /** Others may follow, so how many there are is not known. */
  more?: boolean;
}) {
  const [copied, copy] = useCopy();
  if (!citations.length) return <p className="nothingFound">Nothing in this paper answers this.</p>;
  return (
    <div className="quoteCards">
      {citations.map((citation, index) => (
        <figure key={index} className="quoteCard">
          <div className="quoteHead">
            <span>{more ? `Exact quote ${index + 1}` : citations.length > 1 ? `Exact quote ${index + 1} of ${citations.length}` : "Exact quote"}</span>
            <button
              className="textButton quiet"
              onClick={() => copy(`q${index}`, `“${shownQuote(citation.quote)}” (${pageLabel(citation)})`)}
              aria-label={`Copy quote ${index + 1}`}
            >
              {copied === `q${index}` ? <Check /> : <Copy />}
              {copied === `q${index}` ? "Copied" : "Copy"}
            </button>
          </div>
          <blockquote>“{shownQuote(citation.quote)}”</blockquote>
          <figcaption>
            <button className="pageLink" onClick={() => onJump(citation.page_number, citation.quote, citation.page_end)}>
              {citation.page_end ? `Pages ${citation.page_number}–${citation.page_end}` : `Page ${citation.page_number}`} <ArrowRight />
            </button>
          </figcaption>
        </figure>
      ))}
      {onFollowUp && (
        <button className="textButton" onClick={onFollowUp} title="Ask a question about these sentences">
          Ask about these sentences
        </button>
      )}
    </div>
  );
}

const FIND_STEPS = [
  { key: "reading", label: "Reading the paper", seconds: 2 },
  { key: "finding", label: "Looking for sentences that answer this", seconds: 3 },
];
const FIND_MORE = [{ key: "more", label: "Looking for more", seconds: 2 }];

/**
 * The paper's own sentences: those with the words that are typed, at once and without AI, and
 * those that answer a question, when the reader asks for them.
 */
export function FindPanel({
  paperId,
  messages,
  text,
  onText,
  citing,
  failed,
  onFind,
  onDropped,
  onFollowUp,
  onClear,
  onJump,
}: {
  paperId: string;
  messages: ChatMessage[];
  text: string;
  onText: (text: string) => void;
  citing: Finding[];
  failed: Array<{ question: string; reason: string }>;
  onFind: (question: string, fresh?: boolean) => void;
  onDropped: (question: string) => void;
  onFollowUp: (question: string, citations: Citation[]) => void;
  onClear: () => void;
  onJump: Jump;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.select(), []);
  const { results, current, error } = useInsideSearch(text, { paper_id: paperId });
  const words = results?.papers[0];
  /** What was found before, each with its question, the last one first. */
  const found = useMemo(() => {
    const cites = messages.filter(({ kind }) => kind === "cite");
    return cites.flatMap((answer, at) => (answer.role === "assistant" && cites[at - 1]?.role === "user" ? [{ question: cites[at - 1].content, answer }] : [])).reverse();
  }, [messages]);
  const typed = text.trim();

  function find(question: string) {
    if (!question) return;
    onText("");
    onFind(question);
  }

  return (
    <div className="findPanel">
      <form
        className="findForm"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          find(typed);
        }}
      >
        <label className="searchField">
          <Search />
          <span className="visuallyHidden">Find in this paper</span>
          <input
            ref={box}
            type="search"
            placeholder="A word, or a question"
            maxLength={1000}
            value={text}
            onChange={(event) => onText(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && isComposing(event) && event.preventDefault()}
          />
        </label>
        <button type="submit" className="button primary" disabled={!typed} title="Finds the sentences that answer this, whatever their words (Enter). Uses AI.">
          Find answers
        </button>
      </form>

      {typed ? (
        <section aria-label="With these words" aria-busy={!current && !error}>
          <h2 className="findHead">
            With these words {words && <span className="headingCount">{words.total}</span>}
          </h2>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {words && (
            <ul className="findWords">
              {words.passages.map((passage, index) => (
                <li key={index}>
                  <button type="button" disabled={!passage.page_number} onClick={() => passage.page_number && onJump(passage.page_number, quoteOf(passage))}>
                    <span className="findPage">{passage.page_number ? `p. ${passage.page_number}` : "—"}</span>
                    <span>
                      {KIND[passage.kind] && <em>{KIND[passage.kind]}: </em>}
                      {passage.cut_start && "… "}
                      {passage.parts.map((part, at) => (part.hit ? <mark key={at}>{part.text}</mark> : part.text))}
                      {passage.cut_end && " …"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {current && !words && <p className="hint">Nothing has these words. “Find answers” looks for what they mean.</p>}
        </section>
      ) : (
        !found.length &&
        !citing.length &&
        !failed.length && (
          <div className="emptyPanel">
            <h2>Find it in the paper</h2>
            <p>Type a word to see each place it is used. Ask a question to get the exact sentences that answer it, with their pages.</p>
            <ul className="findExamples">
              {EXAMPLES.map((each) => (
                <li key={each}>
                  <button
                    type="button"
                    onClick={() => {
                      onText(each);
                      box.current?.focus();
                    }}
                  >
                    {each}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )
      )}

      <div aria-live="polite">
        {citing.map(({ id, question, quotes }) => (
          <section key={id} className="findResult">
            <h3>{question}</h3>
            {!!quotes.length && <QuoteCards citations={quotes} onJump={onJump} more />}
            <WorkProgress steps={quotes.length ? FIND_MORE : FIND_STEPS} />
          </section>
        ))}
        {failed.map(({ question, reason }) => (
          <section key={question} className="findResult">
            <h3>{question}</h3>
            <NoAnswer
              reason={reason}
              onRetry={() => {
                onDropped(question);
                onFind(question);
              }}
              onDrop={() => onDropped(question)}
            />
          </section>
        ))}
        {!!found.length && (
          <div className="findEarlier">
            <h2 className="findHead">Found before</h2>
            <ConfirmButton label="Clear" question="Clear what was found?" confirmLabel="Clear" onConfirm={onClear} />
          </div>
        )}
        {found.map(({ question, answer }) => (
          <section key={answer.id} className="findResult">
            <h3>{question}</h3>
            <QuoteCards citations={answer.citations} onJump={onJump} onFollowUp={answer.citations.length ? () => onFollowUp(question, answer.citations) : undefined} />
            <StandIn model={answer.extra.stand_in} />
            <SavedAnswer message={answer} onAgain={() => onFind(question, true)} />
          </section>
        ))}
      </div>
    </div>
  );
}

/** What to light up on its page. The reader's own words are not in the paper. */
function quoteOf({ kind, quote, parts }: Passage): string | undefined {
  if (quote) return quote;
  return kind === "note" || kind === "summary" ? undefined : parts.map((part) => part.text).join("");
}
