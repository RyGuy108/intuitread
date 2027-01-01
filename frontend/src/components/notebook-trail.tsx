"use client";

import { useEffect, useState } from "react";

import { client, type LinkedFrom, type NotebookUse, type WantedWork } from "@/lib/api";
import type { CitedPlace } from "@/lib/cited-passage";
import { authorsAndYear } from "@/lib/format";
import { workFor, type Works } from "@/lib/notebook-citations";
import { libraryPapers, readerNotes, useLinkedFrom, useNotebookUses } from "@/lib/notebook-store";
import { sourceKey, usesOfNote, type Trail, type TrailSource } from "@/lib/notebook-trail";
import { shownQuote } from "@/lib/quotes";

import { CitedPassageView } from "./cited-passage";
import { ArrowRight } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { NoteUses } from "./note-tags";
import type { Place } from "./notebook-nodes";

interface TrailProps {
  notebookId: string;
  trail: Trail;
  works: Works;
  onOpen: (place: Place) => void;
  onUse: (use: NotebookUse, paperId: string) => void;
  onLinked: (link: LinkedFrom) => void;
}

/**
 * What stands behind the sentence the caret is in: the passage it cites, the reader's note on it,
 * and the works that passage takes its own claim from. All of it is looked up, none of it by AI.
 */
export function TrailPanel({ notebookId, trail, works, onOpen, onUse, onLinked }: TrailProps) {
  const linkedFrom = <LinkedFromList notebookId={notebookId} onLinked={onLinked} />;
  const [cited, setCited] = useState<{ of: Trail; place: CitedPlace } | null>(null);
  // Once the caret is in another sentence, that sentence is shown.
  if (cited && cited.of !== trail) setCited(null);
  if (cited?.of === trail) {
    return (
      <div className="nbTrail">
        <CitedPassageView citation={cited.place} backLabel="Back to the trail" onBack={() => setCited(null)} onAdded={() => void libraryPapers.refresh().catch(() => undefined)} />
      </div>
    );
  }
  if (!trail.sentence && !trail.sources.length) {
    return (
      <div className="nbTrail">
        <p className="nbEmpty">
          Click a sentence in your notebook to see what stands behind it: the passage it cites, your note on that passage, and the works the passage itself cites.
        </p>
        {linkedFrom}
      </div>
    );
  }
  return (
    <div className="nbTrail">
      {trail.sentence && <p className="nbTrailSentence">{trail.sentence}</p>}
      {!trail.sources.length && <p className="nbEmpty">This sentence cites nothing. If the point comes from a paper, drag in the note or passage it rests on, or type @ to cite it.</p>}
      {trail.sources.map((source) => (
        <Source
          key={sourceKey(source)}
          source={source}
          sentence={trail.sentence}
          notebookId={notebookId}
          works={works}
          onOpen={onOpen}
          onUse={onUse}
          onCited={(place) => setCited({ of: trail, place })}
        />
      ))}
      {linkedFrom}
    </div>
  );
}

/** The sentences in other notebooks that link to this one. Nothing is shown when there are none. */
function LinkedFromList({ notebookId, onLinked }: Pick<TrailProps, "notebookId" | "onLinked">) {
  const links = useLinkedFrom(notebookId);
  if (!links.length) return null;
  return (
    <section className="nbLinkedFrom">
      <NoteUses title="Linked from" uses={links} onUse={onLinked} />
    </section>
  );
}

const madeOn = (date: string) => new Date(date).toLocaleDateString("en-US", { dateStyle: "medium" });

function Source({
  source,
  sentence,
  notebookId,
  works,
  onOpen,
  onUse,
  onCited,
}: Omit<TrailProps, "trail" | "onLinked"> & { source: TrailSource; sentence: string; onCited: (place: CitedPlace) => void }) {
  const { paperId, page, quote, object, noteId } = source;
  const work = workFor(source, works);
  const inLibrary = !!paperId && works.has(`paper:${paperId}`);
  const note = readerNotes.use()?.find((each) => each.id === noteId);
  const uses = useNotebookUses(inLibrary ? paperId : null);
  const others = usesOfNote(uses, { id: noteId ?? "", page: page ?? 0, quote: quote ?? "" }).filter((use) => use.notebook_id !== notebookId || use.sentence !== sentence);
  const where = [object, page && `page ${page}`].filter(Boolean).join(", ");
  return (
    <section className="nbTrailSource">
      <p className="nbRefTitle">{work ? <MathText text={work.title} /> : "This source is no longer in your library"}</p>
      {work && <p className="nbRefBy">{authorsAndYear(work.authors, work.year)}</p>}
      {quote ? (
        <>
          <h3>The passage{page ? `, page ${page}` : ""}</h3>
          <blockquote>
            <MathText text={shownQuote(quote)} />
          </blockquote>
        </>
      ) : (
        <p className="hint">
          {where && !note ? `Cites ${where}.` : note?.kind === "margin" ? `From your margin note on page ${note.page_number}.` : "Cites the work as a whole, with no passage."}
        </p>
      )}
      {inLibrary && (
        <button type="button" className="textButton nbTrailOpen" onClick={() => onOpen({ paperId: paperId!, page, quote })}>
          {quote ? "Open it on the page" : page ? `Open page ${page}` : "Open the paper"} <ArrowRight />
        </button>
      )}
      {note && (
        <>
          <h3>{note.kind === "margin" ? `Your margin note, ${madeOn(note.created_at)}` : note.text.trim() ? `Your note, ${madeOn(note.created_at)}` : "Your highlight"}</h3>
          {note.text.trim() ? <Markdown text={note.text} /> : <p className="hint">Made on {madeOn(note.created_at)}, without a note.</p>}
        </>
      )}
      {quote && page && inLibrary && <Cites paperId={paperId!} quote={quote} page={page} onCited={onCited} />}
      <NoteUses title="Also used in" uses={others} onUse={(use) => onUse(use, paperId!)} />
    </section>
  );
}

const asked = new Map<string, Promise<WantedWork[]>>();
function citesOf(paperId: string, quote: string, page: number): Promise<WantedWork[]> {
  const key = JSON.stringify([paperId, page, quote]);
  let found = asked.get(key);
  if (!found) {
    asked.set(key, (found = client.sentenceCites(paperId, quote, page)));
    found.catch(() => asked.delete(key));
  }
  return found;
}

/** Where a passage takes its own claim from, by its paper's reference list. */
function Cites({ paperId, quote, page, onCited }: { paperId: string; quote: string; page: number; onCited: (place: CitedPlace) => void }) {
  const [works, setWorks] = useState<WantedWork[] | "failed" | null>(null);
  useEffect(() => {
    let stopped = false;
    citesOf(paperId, quote, page).then(
      (found) => !stopped && setWorks(found),
      () => !stopped && setWorks("failed"),
    );
    return () => {
      stopped = true;
    };
  }, [paperId, quote, page]);
  if (!works) return null;
  return (
    <>
      <h3>This passage cites</h3>
      {works === "failed" ? (
        <p className="hint">Its citations couldn’t be looked up now.</p>
      ) : works.length ? (
        <ul className="nbTrailCites">
          {works.map((work) => (
            <li key={work.reference}>
              <button type="button" title="See what that work says itself" onClick={() => onCited({ paperId, reference: work.reference, claim: quote.slice(0, 2000) })}>
                <MathText text={work.title || work.reference} />
                <span>{[work.byline, work.year].filter(Boolean).join(", ")}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">No other work that could be found in its reference list.</p>
      )}
    </>
  );
}
