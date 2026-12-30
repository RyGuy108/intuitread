"use client";

import { useEffect, useState } from "react";

import { client, type ConnectedPassage, type Nearby } from "@/lib/api";
import { pageLocator } from "@/lib/citation";
import { loadFormatter } from "@/lib/citation-engine";
import { useCitePrefs } from "@/lib/cite-prefs";
import { authorsAndYear } from "@/lib/format";
import { claimWords } from "@/lib/note-sources";
import { sourceHref } from "@/lib/passage-link";
import { wikiCitation } from "@/lib/wikilinks";

import { Check, Close, Plus } from "./icons";
import { MathText } from "./math-text";
import { SourceLink } from "./source-link";

/** Passages of the reader's papers that are close to a sentence they wrote, to cite after it. */
export function SourceFinder({
  claim,
  onCite,
  onClose,
}: {
  /** The sentence as it was when the search was asked for. */
  claim: string;
  onCite: (citation: string) => void;
  onClose: () => void;
}) {
  const prefs = useCitePrefs();
  const [found, setFound] = useState<Nearby | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cited, setCited] = useState<string[]>([]);

  useEffect(() => {
    let stopped = false;
    client.findSources(claimWords(claim) || claim).then(
      (sources) => !stopped && setFound(sources),
      (caught: Error) => !stopped && setError(caught.message),
    );
    return () => {
      stopped = true;
    };
  }, [claim]);

  async function cite(passage: ConnectedPassage) {
    setError(null);
    try {
      const [paper, format] = await Promise.all([client.paper(passage.paper_id), loadFormatter(prefs.style)]);
      const page = passage.page_number;
      const locator = page
        ? pageLocator([page, passage.page_end ?? page], { pageRange: paper.page_range, pageCount: paper.page_count })
        : null;
      const styled = format.inText(paper, prefs.style, locator);
      // A number means nothing in a note, and a footnote style writes out the whole reference.
      const citation = /^\(\D/.test(styled) ? styled : format.inText(paper, "apa", locator);
      onCite(wikiCitation(paper, page, citation));
      setCited((now) => [...now, keyOf(passage)]);
    } catch {
      setError("The citation could not be written. Try again.");
    }
  }

  const label = claimWords(claim);
  return (
    <section className="sourceFinder" aria-label="Sources for this sentence">
      <header>
        <p>
          In your papers, for <q>{label.length > 90 ? `${label.slice(0, 90).trimEnd()}…` : label}</q>
        </p>
        <button type="button" className="iconButton small" onClick={onClose} aria-label="Close the sources">
          <Close />
        </button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!found
        ? !error && (
            <p className="hint" role="status">
              <span className="spinner" aria-hidden /> Looking through your papers…
            </p>
          )
        : !found.passages.length && (
            <p className="hint" role="status">
              {found.searched
                ? "No passage in your papers is close to this. They are found by the words they share, so the paper’s own terms find more."
                : "Your library has no papers to look in yet."}
            </p>
          )}
      {!!found?.passages.length && (
        <>
          <ul className="passages">
            {found.passages.map((passage) => {
              const done = cited.includes(keyOf(passage));
              return (
                <li key={keyOf(passage)}>
                  <SourceLink source={passage} href={sourceHref(passage)} newTab>
                    {authorsAndYear(passage.authors, passage.year)} <MathText text={passage.title} />
                  </SourceLink>
                  <button
                    type="button"
                    className="textButton"
                    disabled={done}
                    aria-label={`Cite ${passage.title}, page ${passage.page_number}`}
                    onClick={() => void cite(passage)}
                  >
                    {done ? <Check /> : <Plus />} {done ? "Cited" : "Cite"}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="hint">Found by the words they share. Read the passage before you cite it.</p>
        </>
      )}
    </section>
  );
}

const keyOf = (passage: ConnectedPassage) => `${passage.paper_id} ${passage.page_number} ${passage.quote}`;
