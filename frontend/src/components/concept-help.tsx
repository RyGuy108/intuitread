"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { client, LEVELS, type Lesson, type Level, type Term } from "@/lib/api";
import { showable } from "@/lib/live-answer";
import { placeCard, type Anchor, type CardPlace } from "@/lib/preview-place";
import { pickedTerm } from "@/lib/terms";

import { Fold } from "./fold";
import { ChevronLeft, Close } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";

/** Something to explain. Without a `meaning` there is nothing to show yet, so it is taught at once. */
export interface Idea extends Omit<Term, "meaning"> {
  meaning?: string;
  /** The text the reader met it in. */
  context?: string;
}

interface Teaching {
  text: string;
  lesson: Lesson | null;
  error: string | null;
}

type Open = (idea: Idea, at: Element | Anchor) => void;
const OpenContext = createContext<Open>(() => undefined);

/** Opens the explanation of a term beside the element it was asked at. */
export const useConcept = () => useContext(OpenContext);

const CARD_WIDTH = 380;
const CONTEXT_CHARS = 600;
const BLOCK = "li, p, dd, dt, td, blockquote";

/** What stands around a word: the point, paragraph or definition it is in. */
const around = (element: Element | null | undefined) =>
  (element?.closest(BLOCK)?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, CONTEXT_CHARS);

/**
 * Lets the reader have any term explained in place, wherever it stands in the text inside: a click
 * on an underlined term shows its short explanation, and any other words can be selected and looked
 * up. From there it is taught step by step, down to the ideas it builds on.
 */
export function ConceptHelp({
  paperId,
  level,
  onAsk,
  children,
}: {
  paperId: string;
  level: Level;
  /** Take the term into the chat. */
  onAsk: (term: string) => void;
  children: React.ReactNode;
}) {
  // The idea on show is the last one; the ones before it are what "Back" returns to.
  const [trail, setTrail] = useState<Idea[]>([]);
  const [place, setPlace] = useState<CardPlace | null>(null);
  const [picked, setPicked] = useState<{ idea: Idea; at: Anchor; inCard: boolean } | null>(null);
  const [taught, setTaught] = useState<Record<string, Teaching>>({});
  const card = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const asked = useRef(new Set<string>());

  const keyOf = useCallback((term: string, simpler: boolean) => `${level} ${simpler} ${term.toLowerCase()}`, [level]);

  const teach = useCallback(
    async (idea: Idea, simpler: boolean) => {
      const key = keyOf(idea.term, simpler);
      if (asked.current.has(key)) return; // being written, or here already
      asked.current.add(key);
      const show = (now: Partial<Teaching>) =>
        setTaught((all) => ({ ...all, [key]: { text: "", lesson: null, error: null, ...now } }));
      show({});
      try {
        const { term, meaning = "", context = "" } = idea;
        const lesson = await client.teach(paperId, { term, meaning, context, level, simpler }, (text) => show({ text }));
        show({ text: lesson.explanation, lesson });
      } catch (caught) {
        asked.current.delete(key);
        show({ error: (caught as Error).message });
      }
    },
    [keyOf, level, paperId],
  );

  const open = useCallback<Open>(
    (idea, at) => {
      const box = at instanceof Element ? at.getBoundingClientRect() : at;
      if (at instanceof HTMLElement) cameFrom.current = at;
      setPicked(null);
      setPlace(placeCard(box, CARD_WIDTH, { width: window.innerWidth, height: window.innerHeight }));
      setTrail([at instanceof Element && !idea.context ? { ...idea, context: around(at) } : idea]);
      if (!idea.meaning) void teach(idea, false);
    },
    [teach],
  );

  /** From within the card: one step down. */
  function deeper(idea: Idea) {
    setPicked(null);
    setTrail((now) => [...now, idea]);
    if (!idea.meaning) void teach(idea, false);
  }

  const close = useCallback(() => {
    setTrail([]);
    cameFrom.current?.focus({ preventScroll: true });
    cameFrom.current = null;
  }, []);

  const shown = trail.at(-1);
  const isOpen = shown !== undefined;

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!card.current?.contains(target) && !target.closest?.(".lookUp")) setTrail([]);
    };
    // Heard first, so that Escape closes the card and nothing behind it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [isOpen, close]);

  // Another idea starts at its top, not where the last one was scrolled to, and what was clicked to
  // get to it is gone, so the card takes the focus.
  useLayoutEffect(() => {
    card.current?.scrollTo({ top: 0 });
    card.current?.focus({ preventScroll: true });
  }, [trail.length]);

  useEffect(() => {
    const onChange = () => {
      if (window.getSelection()?.isCollapsed ?? true) setPicked(null);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  /** Offers to look up what has just been selected. */
  function onSelected() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const element = node instanceof Element ? node : node.parentElement;
    const term = pickedTerm(selection.toString());
    if (!term || !element || element.closest("input, textarea, math-field, [contenteditable], .katex")) return setPicked(null);
    const { left, top, right, bottom } = range.getBoundingClientRect();
    setPicked({ idea: { term, context: around(element) }, at: { left, top, right, bottom }, inCard: !!element.closest(".conceptCard") });
  }

  const usual = shown && taught[keyOf(shown.term, false)];
  const simpler = shown && taught[keyOf(shown.term, true)];

  return (
    <OpenContext.Provider value={open}>
      {/* The card's own events arrive here too, so its words can be looked up like any others. */}
      <div className="conceptHelp" onPointerUp={() => window.setTimeout(onSelected)} onKeyUp={(event) => event.shiftKey && onSelected()}>
        {children}
        {picked &&
          createPortal(
            <div
              className="lookUp"
              style={{
                left: Math.min(Math.max(90, (picked.at.left + picked.at.right) / 2), window.innerWidth - 90),
                top: picked.at.top > 50 ? picked.at.top - 38 : picked.at.bottom + 6,
              }}
            >
              <button
                type="button"
                className="button small"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (picked.inCard) deeper(picked.idea);
                  else open(picked.idea, picked.at);
                }}
              >
                What does this mean?
              </button>
            </div>,
            document.body,
          )}
        {shown &&
          place &&
          createPortal(
            <div
              ref={card}
              className="conceptCard"
              role="dialog"
              aria-label={`About ${shown.term}`}
              tabIndex={-1}
              style={place}
            >
              <div className="conceptHead">
                {trail.length > 1 && (
                  <button
                    type="button"
                    className="iconButton small"
                    onClick={() => setTrail((now) => now.slice(0, -1))}
                    aria-label={`Back to ${trail.at(-2)!.term}`}
                    title={`Back to ${trail.at(-2)!.term}`}
                  >
                    <ChevronLeft />
                  </button>
                )}
                <h3>
                  <MathText text={shown.term} />
                </h3>
                <button type="button" className="iconButton small" onClick={close} aria-label="Close" title="Close">
                  <Close />
                </button>
              </div>
              <TermMeaning idea={shown} />
              {usual ? (
                <LessonView teaching={usual} retry={() => void teach(shown, false)} deeper={deeper} />
              ) : (
                <button type="button" className="button small" onClick={() => void teach(shown, false)}>
                  Explain it step by step
                </button>
              )}
              {simpler && (
                <section className="simplerLesson" aria-label="Explained more simply">
                  <h4>More simply</h4>
                  <LessonView teaching={simpler} retry={() => void teach(shown, true)} deeper={deeper} />
                </section>
              )}
              {usual?.lesson && (
                <div className="conceptActions">
                  {!simpler && (
                    <button type="button" className="textButton" onClick={() => void teach(shown, true)}>
                      Still not clear? Explain it more simply
                    </button>
                  )}
                  <button
                    type="button"
                    className="textButton"
                    onClick={() => {
                      setTrail([]);
                      onAsk(shown.term);
                    }}
                  >
                    Ask in chat
                  </button>
                  <span className="hint">{LEVELS.find((l) => l.value === level)?.label} level</span>
                </div>
              )}
            </div>,
            document.body,
          )}
      </div>
    </OpenContext.Provider>
  );
}

/** What a term means, with an example and where the paper needs it. */
export function TermMeaning({ idea, terms = [] }: { idea: Idea; terms?: Term[] }) {
  return (
    <div className="termMeaning">
      {idea.meaning && <TermText text={idea.meaning} terms={terms} />}
      {idea.example && <TermText text={`**For example:** ${idea.example}`} terms={terms} />}
      {idea.in_paper && <TermText text={`**In this paper:** ${idea.in_paper}`} terms={terms} />}
    </div>
  );
}

function LessonView({ teaching, retry, deeper }: { teaching: Teaching; retry: () => void; deeper: (idea: Idea) => void }) {
  const { text, lesson, error } = teaching;
  if (error)
    return (
      <div>
        <p className="error" role="alert">
          {error}
        </p>
        <button type="button" className="button small" onClick={retry}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="lesson" aria-busy={!lesson}>
      {text ? (
        <Markdown text={lesson ? text : showable(text)} />
      ) : (
        <p className="hint" role="status">
          <span className="spinner" aria-hidden /> Working out how to explain it…
        </p>
      )}
      {!!lesson?.builds_on.length && (
        <div className="buildsOn">
          <h4>It builds on</h4>
          <ul>
            {lesson.builds_on.map((idea) => (
              <li key={idea.term}>
                <button type="button" className="termLink" onClick={() => deeper(idea)}>
                  {idea.term}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Markdown in which the terms that have an explanation can be clicked to see it. */
export function TermText({ text, terms }: { text: string; terms: Term[] }) {
  const explain = useConcept();
  return (
    <Markdown
      text={text}
      terms={terms}
      renderTerm={(index, words) => <TermButton term={terms[index]} words={words} onOpen={explain} />}
    />
  );
}

function TermButton({ term, words, onOpen }: { term: Term; words: React.ReactNode; onOpen: Open }) {
  return (
    <button type="button" className="termLink" title={`What “${term.term}” means`} onClick={(event) => onOpen(term, event.currentTarget)}>
      {words}
    </button>
  );
}

/** Every term that is explained, in a line. */
export function TermList({ terms }: { terms: Term[] }) {
  const explain = useConcept();
  const sorted = useMemo(() => [...terms].sort((a, b) => a.term.localeCompare(b.term)), [terms]);
  if (!sorted.length) return null;
  return (
    <Fold id="ai-summary-terms" title="Terms explained" count={sorted.length} plain defaultOpen>
      <ul className="termList">
        {sorted.map((term) => (
          <li key={term.term}>
            <TermButton term={term} words={<MathText text={term.term} />} onOpen={explain} />
          </li>
        ))}
      </ul>
    </Fold>
  );
}

/** Look up a word that is explained nowhere. */
export function LookUpForm() {
  const explain = useConcept();
  const [text, setText] = useState("");
  const term = pickedTerm(text);
  return (
    <form
      className="lookUpForm"
      onSubmit={(event) => {
        event.preventDefault();
        if (term) explain({ term }, event.currentTarget);
      }}
    >
      <label htmlFor="look-up-term">Another word you don&rsquo;t know? Look it up, or select it anywhere in this panel.</label>
      <div>
        <input id="look-up-term" value={text} onChange={(event) => setText(event.target.value)} maxLength={100} placeholder="e.g. a term from the abstract" />
        <button type="submit" className="button small" disabled={!term}>
          Explain
        </button>
      </div>
    </form>
  );
}
