"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { markTourSeen, placeCard, type Box, type TourId } from "@/lib/tour";

export interface TourStep {
  /** The `data-tour` name of what the step points at. Without one the card sits in the middle. */
  target?: string;
  title: string;
  body: React.ReactNode;
}

const WELCOME: TourStep = {
  title: "Welcome to IntuitRead",
  body: "Find the papers on a question, know what to read first, and understand each paper with answers that quote it. Here is where the main tools are.",
};
const TEAM_WORKSPACES: TourStep = {
  target: "workspaces",
  title: "Personal and team workspaces",
  body: "A personal workspace is only yours. A team workspace also has folders that everyone in the team sees. What you read and write in it stays yours until you share it.",
};

/** `teams`: whether there can be team workspaces. */
export const libraryTour = (teams: boolean): TourStep[] => [
  WELCOME,
  {
    target: "workspaces",
    title: "One workspace for each project",
    body: "Its folders, papers, notebooks, searches and open tabs are kept apart from those of your other projects. Click here to change to another one, to make one, or to edit this one.",
  },
  ...(teams ? [TEAM_WORKSPACES] : []),
  {
    target: "folders",
    title: "Folders sort a workspace",
    body: "Make one for each topic, with folders inside it if you like. The arrow beside a folder shows what is in it. Drag papers, notebooks, websites and folders onto a folder to file them.",
  },
  {
    target: "list",
    title: "Move to a folder, or to another workspace",
    body: (
      <>
        Click the folder beside a paper, or choose Move&hellip; in its &#8943; menu. A folder here keeps it in this workspace; another workspace takes it out of this one. You can also drag it onto
        the workspace&rsquo;s name to see the others.
      </>
    ),
  },
  {
    target: "tabs",
    title: "Your tabs wait for you",
    body: "Papers and notebooks you open stay here as tabs. Each workspace has its own row, and it is as you left it when you come back.",
  },
  {
    target: "literature-review",
    title: "Literature review",
    body: "Ask a research question. IntuitRead searches OpenAlex, Semantic Scholar and arXiv, rates each paper against your question, and lets you keep or skip the results.",
  },
  {
    target: "write",
    title: "Write, and check what you wrote",
    body: "Notebooks keep your writing beside your highlights and notes, and you can pin notes to the notebook they are for. Check a draft, in the menu beside Add, compares each of its claims with your papers.",
  },
  {
    target: "add-paper",
    title: "Add a paper",
    body: "Already have one? Upload a PDF, paste an arXiv ID, DOI or link, or import from Zotero. Websites and notebooks are added here too. Open a paper to see the reading tools.",
  },
  {
    target: "settings",
    title: "Set up your note tags",
    body: "In Settings, under Note tags, name the tags you want for your notes, such as critiques or observations. They are then one click away on every highlight and margin note.",
  },
];

export const READER_TOUR: TourStep[] = [
  {
    target: "guide-tab",
    title: "Start with Guide",
    body: "The concepts to know before you read this paper, and the papers to read first. It is written the first time you open the tab.",
  },
  {
    target: "reading-tools",
    title: "Explain anything you select",
    body: (
      <>
        Drag across text, then choose Explain, a highlight color or Add note. For an equation, figure or table, choose Snip{" "}
        <kbd>S</kbd> and drag a box around it.
      </>
    ),
  },
  {
    target: "find-tab",
    title: "Find the exact sentence",
    body: (
      <>
        Type a word to see each place it is used, or ask a question to get the paper&rsquo;s own sentences that answer it,
        with their pages <kbd>F</kbd>.
      </>
    ),
  },
  {
    target: "ask-tab",
    title: "Ask about the paper",
    body: "Ask questions and get answers that quote the sentences they rely on.",
  },
  {
    target: "notebook",
    title: "Write beside the paper",
    body: "Opens a notebook next to the page. Choose which one: another in this workspace, or a new one. Your highlights and notes can go into it with a link to their place.",
  },
  {
    target: "cite",
    title: "Cite it",
    body: (
      <>
        Copy the reference in APA, IEEE and other styles, or as BibTeX <kbd>C</kbd>. To see this tour again, open the
        ⋯ menu.
      </>
    ),
  },
];

/** Where the side panel would cover the paper, it stays closed and its steps point at its button. */
export const READER_TOUR_NARROW: TourStep[] = READER_TOUR.map((step) =>
  step.target?.endsWith("-tab")
    ? { ...step, target: "panel", body: <>{step.body} It is in the side panel, which this button opens.</> }
    : step,
);

const RING = 4;

const same = (a: Box | null, b: Box | null) =>
  a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

/**
 * A short tour that points at the page's main tools, one card at a time. Escape or Skip ends it,
 * and either way it does not open by itself again in this browser.
 */
export function Tour({
  id,
  steps,
  within,
  onStep,
  onClose,
}: {
  id: TourId;
  steps: TourStep[];
  /** Where to look for what the steps point at, when there can be two of it on the page. */
  within?: React.RefObject<HTMLElement | null>;
  /** Told what each step points at, so the page can bring it into view. */
  onStep?: (target: string | undefined) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState<Box | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = steps[index];
  const last = index === steps.length - 1;

  useEffect(() => onStep?.(step.target), [onStep, step]);

  // Follow the target every frame: it can appear late (a panel opening) or move (a resize).
  useEffect(() => {
    let frame = 0;
    let scrolled = false;
    const follow = () => {
      const element = step.target ? (within?.current ?? document).querySelector<HTMLElement>(`[data-tour="${step.target}"]`) : null;
      if (element && !scrolled) {
        scrolled = true;
        element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
      const rect = element?.getBoundingClientRect();
      const box = rect?.width ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
      setTarget((current) => (same(current, box) ? current : box));
      if (card.current) {
        const spot = placeCard(
          box,
          { width: card.current.offsetWidth, height: card.current.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
        );
        setPlace((current) => (current?.left === spot.left && current.top === spot.top ? current : spot));
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [step, within]);

  // Focus moves into the card, and back to where it was when the tour ends.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    next.current?.focus({ preventScroll: true });
    return () => before?.focus({ preventScroll: true });
  }, []);

  function close() {
    markTourSeen(id);
    onClose();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Escape") close();
    if (event.key === "ArrowRight" && !last) setIndex(index + 1);
    if (event.key === "ArrowLeft" && index > 0) setIndex(index - 1);
    if (event.key === "Tab") {
      const buttons = [...(card.current?.querySelectorAll("button") ?? [])];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      event.preventDefault();
      buttons[(at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  }

  return (
    // The page behind can't be clicked meanwhile, and a stray click doesn't take focus or end the tour.
    <div className={`tour ${target ? "" : "noTarget"}`} onMouseDown={(event) => event.preventDefault()}>
      {target && (
        <div
          className="tourRing"
          aria-hidden
          style={{
            left: target.left - RING,
            top: target.top - RING,
            width: target.width + 2 * RING,
            height: target.height + 2 * RING,
          }}
        />
      )}
      <div
        ref={card}
        className="tourCard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        style={place ?? { opacity: 0 }}
        onKeyDown={onKeyDown}
      >
        <div aria-live="polite">
          <h2 id="tour-title">{step.title}</h2>
          <p id="tour-body">{step.body}</p>
        </div>
        <div className="tourFoot">
          <span className="tourCount">
            {index + 1} of {steps.length}
          </span>
          {!last && (
            <button type="button" className="textButton quiet" onClick={close}>
              Skip
            </button>
          )}
          {index > 0 && (
            <button type="button" className="button small" onClick={() => setIndex(index - 1)}>
              Back
            </button>
          )}
          <button ref={next} type="button" className="button small primary" onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
