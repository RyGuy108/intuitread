"use client";

import type { Editor } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { client, type Paper } from "@/lib/api";
import { amount } from "@/lib/credit-text";
import { authorsAndYear } from "@/lib/format";
import { workOf } from "@/lib/notebook-clips";
import { answerAt, evidenceTable, fillWith, isUnfilled, MOST_QUESTIONS, openRows, quotesOf, type EvidenceRow } from "@/lib/notebook-evidence";
import { folders, libraryPapers, readerNotes } from "@/lib/notebook-store";
import { folderFamily } from "@/lib/folder-path";

import { Dialog } from "./dialog";
import { ArrowRight, Search } from "./icons";
import { MathText } from "./math-text";
import { Card, CardBox, OpenButton, useCitation } from "./notebook-nodes";

/** More than this is a page of its own, and too much to ask for at once. */
const MOST_PAPERS = 30;

/** Which papers and questions a new table has. */
export function EvidenceDialog({ folderId, onInsert, onClose }: { folderId: string | null; onInsert: (table: ReturnType<typeof evidenceTable>) => void; onClose: () => void }) {
  const papers = libraryPapers.use();
  const all = folders.use();
  const [picked, setPicked] = useState<string[]>([]);
  const [questions, setQuestions] = useState<string[]>(() => Array<string>(MOST_QUESTIONS).fill(""));
  const [query, setQuery] = useState("");
  // Those of the workspace; a search finds the others too.
  const near = useMemo(() => {
    const family = new Set(folderId ? folderFamily(all ?? [], folderId).map(({ id }) => id) : []);
    const here = (papers ?? []).filter((paper) => paper.folder_id && family.has(paper.folder_id));
    return here.length ? here : (papers ?? []);
  }, [papers, all, folderId]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? (papers ?? []).filter((paper) => words.every((word) => `${paper.title} ${paper.authors.join(" ")} ${paper.year ?? ""}`.toLowerCase().includes(word))) : near;
  const asked = questions.map((each) => each.replace(/\s+/g, " ").trim()).filter(Boolean);
  const ready = picked.length > 0 && picked.length <= MOST_PAPERS && asked.length > 0;
  return (
    <Dialog title="Evidence table" className="pickDialog nbEvidenceDialog" onClose={onClose}>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          const byId = new Map((papers ?? []).map((paper) => [paper.id, paper]));
          onInsert(evidenceTable(picked.flatMap((id) => (byId.has(id) ? [{ id, work: workOf(byId.get(id) as Parameters<typeof workOf>[0]) }] : [])), asked));
        }}
      >
        <fieldset className="wide">
          <legend>Questions, one for each column</legend>
          {questions.map((question, index) => (
            <input
              key={index}
              aria-label={`Question ${index + 1}`}
              autoFocus={!index}
              maxLength={300}
              value={question}
              placeholder={["How large was the sample?", "What was measured?", "What was found?"][index]}
              onChange={(event) => setQuestions(questions.map((each, at) => (at === index ? event.target.value : each)))}
            />
          ))}
        </fieldset>
        <fieldset className="wide">
          <legend>
            Papers, one for each row{picked.length > 0 && <span className="foldCount"> {picked.length} chosen</span>}
          </legend>
          <label className="searchField">
            <Search />
            <span className="visuallyHidden">Search your papers</span>
            <input type="search" placeholder="Search all your papers" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <ul className="pickPapers" aria-label="Papers">
            {shown.map((paper) => (
              <li key={paper.id}>
                <label>
                  <input type="checkbox" checked={picked.includes(paper.id)} onChange={(event) => setPicked(event.target.checked ? [...picked, paper.id] : picked.filter((id) => id !== paper.id))} />
                  <PaperName paper={paper} />
                </label>
              </li>
            ))}
          </ul>
          {papers && !shown.length && <p className="hint">{words.length ? "No paper has those words." : "There are no papers in your library yet."}</p>}
        </fieldset>
        {picked.length > MOST_PAPERS && (
          <p className="error wide" role="alert">
            Choose at most {MOST_PAPERS} papers.
          </p>
        )}
        <p className="hint wide">You fill in the cells, or click one and choose Find answers.</p>
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!ready}>
            Insert
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function PaperName({ paper }: { paper: Paper }) {
  return (
    <span>
      <MathText text={paper.title} />
      <small>{authorsAndYear(paper.authors, paper.year)}</small>
    </span>
  );
}

const many = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** Says what looking for answers fills and costs, before it is started. */
export function FindAnswersDialog({ editor, table, busy, onStart, onClose }: { editor: Editor; table: number; /** Something else is being made. */ busy: boolean; onStart: (rows: EvidenceRow[]) => void; onClose: () => void }) {
  const [rows] = useState(() => openRows(editor.state.doc, table));
  const [cost, setCost] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!rows.length) return;
    let stopped = false;
    client.estimateEvidence(rows).then(
      ({ credits }) => !stopped && setCost(credits),
      (caught: Error) => !stopped && setError(caught.message),
    );
    return () => {
      stopped = true;
    };
  }, [rows]);
  const cells = rows.reduce((sum, { questions }) => sum + questions.length, 0);
  return (
    <Dialog title="Find answers" onClose={onClose}>
      {cells ? (
        <>
          <p>
            This fills <strong>{many(cells, "empty cell")}</strong> from {many(rows.length, "paper")}.{" "}
            <span role="status">
              {cost === undefined ? !error && "Working out what it uses…" : cost === null ? "What it costs is not known for the model you chose." : cost === 0 ? "It uses no credits." : `It uses about ${amount(cost)} ${amount(cost) === "1" ? "credit" : "credits"}.`}
            </span>
          </p>
          <p className="hint">Each answer comes with a sentence that was found word for word in the paper. Cells with something in them stay as they are. Keep this notebook open until it is done.</p>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <p>There is no empty cell to fill. Each row needs a paper cited in its first cell, and each column a question at its top. Clear a cell to have it looked up again.</p>
      )}
      <div className="detailsActions">
        <button type="button" className="button" onClick={onClose}>
          {cells ? "Cancel" : "Close"}
        </button>
        {cells > 0 && (
          <button type="button" className="button primary" disabled={cost === undefined || busy} onClick={() => onStart(rows)}>
            Find answers
          </button>
        )}
      </div>
    </Dialog>
  );
}

const WIDTH = 360;

/** Beside a cell that was clicked: the sentence its answer rests on, or the reader's highlights in
 * that paper to fill it from. It goes away as soon as they write. */
export function AnswerCard({ editor, pos, byKey, onFind, onClose }: { editor: Editor; pos: number; byKey: boolean; onFind: (table: number) => void; onClose: () => void }) {
  const answer = useMemo(() => answerAt(editor.state.doc, pos), [editor, pos]);
  const anchor = useMemo(() => ({ current: editor.view.nodeDOM(pos) as HTMLElement | null }), [editor, pos]);
  const quote = answer && quotesOf(answer.node)[0];
  const notes = readerNotes.use();
  const papers = libraryPapers.use();
  const highlights = useMemo(() => (answer?.paperId && !quote ? (notes ?? []).filter((note) => note.paper_id === answer.paperId && note.quote).sort((a, b) => a.page_number - b.page_number) : []), [notes, answer, quote]);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const inCard = (target: EventTarget | null) => target instanceof Element && !!target.closest(".nbCard");
    const onPress = (event: PointerEvent) => !inCard(event.target) && close.current();
    const onScroll = (event: Event) => !inCard(event.target) && close.current();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        editor.view.focus();
      } else if (inCard(event.target) || ["Shift", "Control", "Meta", "Alt", "Tab"].includes(event.key)) return;
      close.current();
    };
    const onUpdate = () => close.current();
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    editor.on("update", onUpdate);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      editor.off("update", onUpdate);
    };
  }, [editor]);
  useEffect(() => {
    // Opened with the keyboard, its buttons are the next thing to use.
    if (byKey) document.querySelector<HTMLElement>(".nbCard button")?.focus();
  }, [byKey, highlights]);
  if (!answer) return null;
  if (quote) return <QuoteCard cited={quote} anchor={anchor} onClose={onClose} />;
  const open = isUnfilled(answer);
  if (!open && !highlights.length) return null;
  const paper = papers?.find(({ id }) => id === answer.paperId);
  return (
    <CardBox anchor={anchor} width={Math.min(WIDTH, window.innerWidth - 16)} redrawn={highlights.length} role="dialog" aria-label={open ? "Fill this cell" : "Add its source"} onMouseDown={(event) => event.preventDefault()}>
      <div className="nbAnswerCard">
        {highlights.length > 0 && (
          <>
            <p className="nbCardPlace nbFillFrom">{open ? "Fill it from a highlight" : "Add its source from a highlight"}</p>
            <ul className="nbFill">
              {highlights.map((note) => (
                <li key={note.id}>
                  <button
                    type="button"
                    onClick={() => {
                      const now = answerAt(editor.state.doc, pos);
                      if (now) fillWith(editor, now, { paperId: note.paper_id, page: note.page_number, quote: note.quote, noteId: note.id, noteKind: "highlight", work: workOf(paper as Parameters<typeof workOf>[0]) });
                      editor.view.focus();
                      onClose();
                    }}
                  >
                    <span>{note.quote}</span>
                    <small>p. {note.page_number}</small>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {open && (
          <div className="nbCardActions">
            <button type="button" className="textButton" onClick={() => (onClose(), onFind(answer.table))}>
              Find answers… <ArrowRight />
            </button>
          </div>
        )}
      </div>
    </CardBox>
  );
}

function QuoteCard({ cited, anchor, onClose }: { cited: Parameters<typeof useCitation>[0]; anchor: React.RefObject<HTMLElement | null>; onClose: () => void }) {
  const { open } = useCitation(cited);
  return (
    <Card anchor={anchor} cited={cited} onHide={onClose}>
      <OpenButton cited={cited} open={open && (() => (onClose(), open()))} />
    </Card>
  );
}
