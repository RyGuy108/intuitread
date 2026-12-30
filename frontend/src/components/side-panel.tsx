"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import {
  client,
  LEVELS,
  memoryUrl,
  READING_STATUS,
  type Attachment,
  type Backlink,
  type ChangesMade,
  type ChatMessage,
  type Citation,
  type Connection,
  type Highlight,
  type Level,
  type MarginNote,
  type Paper,
  type PaperInTeam,
  type Prerequisites,
  type ReadingStatus,
  type StructuredSummary,
  type SummarySection,
  type Term,
} from "@/lib/api";
import { TYPICAL } from "@/lib/credit-text";
import { AttachmentError, MAX_ATTACHMENTS, readAttachment } from "@/lib/attachments";
import { isComposing } from "@/lib/composing";
import { bothSummaries, dropDraft, highlightDraft, keepDraft, keepSummary, marginDraft, readDraft, unsavedSummary } from "@/lib/drafts";
import { ENTRY_TYPES, entryType } from "@/lib/citation";
import type { CitedPlace } from "@/lib/cited-passage";
import type { Selected } from "@/lib/connect";
import { mergeTerms } from "@/lib/terms";
import { showable, type LiveAnswerStore } from "@/lib/live-answer";
import { shortVersionSoFar } from "@/lib/short-version";
import { PLAN_USAGE_URL } from "@/lib/model-choice";
import { pageLabel, shownQuote } from "@/lib/quotes";
import { useOnReturn } from "@/lib/use-on-return";

import { ArrowRight, BookIcon, Check, ChevronLeft, ChevronRight, Close, Copy, Download, Grip, Paperclip, Pencil, RouteIcon, Search, Trash } from "./icons";
import { Answer } from "./answer";
import { ChangesList } from "./changes-made";
import { Citations } from "./citations";
import { CiteTools } from "./cite-tools";
import { CitedPassageView } from "./cited-passage";
import { ConnectView } from "./connect-view";
import { CompareTake } from "./compare-take";
import { ConceptHelp, LookUpForm, TermList, TermMeaning, TermText, useConcept } from "./concept-help";
import { FeatureLink } from "./feature-link";
import { Fold, useOpenFolds } from "./fold";
import { CreditHint } from "./credits";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { MatchingPassages } from "./matching-passages";
import { MathText } from "./math-text";
import { NoteEditor } from "./note-editor";
import { PaperResources } from "./paper-resources";
import { PaperCostView } from "./paper-cost";
import { SuggestedPapers } from "./paper-suggestions";
import { SharedMark, ShareToggle, TeamPanel } from "./team-notes";
import { TopicChanged, TopicHint, TopicLine, useResearchTopic } from "./research-topic";
import { AddedAt, WhySavedForm } from "./why-saved";
import { WorkProgress, WriteProgress } from "./work-progress";

export type Tab = "overview" | "guide" | "ask" | "notes" | "team";
const ANSWERED_AT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const TABS: Tab[] = ["overview", "guide", "ask", "notes"];
export type AskMode = "ask" | "cite";
export interface AskOptions {
  outside?: boolean;
  hard?: boolean;
  attachments?: Attachment[];
  /** A new answer in place of a saved one. */
  fresh?: boolean;
  /** With that: the passage the question was about. */
  focus?: string;
}
export type Dock = "left" | "right";

/** A request that has no answer yet: shown at the end of the chat until it arrives. */
export interface PendingTurn {
  kind: "chat" | "explain";
  text: string;
  label?: string;
  page?: number;
  image?: string;
  /** A question of the reader's own about a snipped region. */
  question?: string;
  /** The passage a question was asked about. */
  focus?: string;
  /** Names of documents attached to a question. */
  attachments?: string[];
}

interface QueuedTurn extends PendingTurn {
  id: string;
}

/** One that got no answer, kept so that the reader need not write it again. */
export interface FailedTurn extends QueuedTurn {
  reason: string;
}

export interface ChatState {
  messages: ChatMessage[];
  /** Requests without an answer yet, in order. The first is being answered; the rest wait. */
  queue: QueuedTurn[];
  failed: FailedTurn[];
  /** Snipped images by message id, kept for this visit only (they are not stored). */
  images: Record<string, string>;
}

interface SidePanelProps {
  /** A figure, table or equation kept in view above the tabs' content. */
  kept?: React.ReactNode;
  tab: Tab;
  onTab: (tab: Tab) => void;
  paper: Paper;
  level: Level;
  onLevel: (level: Level) => void;
  onStatus: (status: ReadingStatus) => void;
  chat: ChatState;
  /** The words of the first request's answer, as they are written. */
  liveAnswer: LiveAnswerStore;
  /** Ask or Find (kept as "cite" in code and in saved chats), the two modes of the Ask tab's box. */
  askMode: AskMode;
  onAskMode: (mode: AskMode) => void;
  /** A passage being connected to the reader's other papers, shown in place of the chat. */
  connecting: Selected | null;
  /** The citation whose cited paper is being looked into. */
  citation: CitedPlace | null;
  onCitationClose: () => void;
  onCitedAdded: () => void;
  onConnectClose: () => void;
  onConnectNote: (connection: Connection) => Promise<boolean>;
  /** A passage from the paper attached to the next Explain or question. */
  attached: string | null;
  /** Where the attached passage came from, when not a selection ("Found: …"). */
  attachedLabel: string | null;
  /** A snipped region attached to the next question, shown as a thumbnail. */
  attachedImage: string | null;
  onClearAttached: () => void;
  onAsk: (question: string, options?: AskOptions) => void;
  /** Cite searches waiting for their sentences. */
  citing: string[];
  /** Searches that failed, with what went wrong. */
  citeFailed: Array<{ question: string; reason: string }>;
  onCite: (question: string, fresh?: boolean) => void;
  onCiteDropped: (question: string) => void;
  /** Show the paper's matching passages while a question is typed. */
  passagesFirst: boolean;
  /** Take a Cite answer into a question, attached to the next question or Explain. */
  onFollowUp: (question: string, citations: Citation[]) => void;
  onCancelQueued: (id: string) => void;
  onRetry: (id: string) => void;
  onFailedDropped: (id: string) => void;
  /** What the AI changed in the library for a message was taken back. */
  onChangesUndone: (messageId: string, changes: ChangesMade) => void;
  /** How far IntuitRead has read the paper ahead of questions. */
  /** The reader's own model answers: there is no stronger one to turn to. */
  ownModel: boolean;
  /** Which model answers and at what effort, or null in demo mode. */
  answeredBy: string | null;
  /** The reader's ChatGPT plan pays for the answers. */
  onPlan: boolean;
  /** What "Think harder" does. */
  hardHint: string;
  /** Open the AI model settings. */
  onModel: () => void;
  onExplainAttached: () => void;
  onClearChat: () => void;
  /** Go to a page, and flash the quoted sentence on it when there is one. */
  onJump: (page: number, quote?: string, pageEnd?: number | null) => void;
  /** Save the reader's summary; resolves to whether the server has it. */
  /** Saves the summary written over one of `over`; when something else is saved by now, says what. */
  onSummary: (summary: string, over: string[], retrying?: boolean) => Promise<"saved" | "failed" | { theirs: string }>;
  /** Save why the paper was saved; rejects when it can't be. */
  onWhySaved: (note: string) => Promise<unknown>;
  /** The team folders this paper is in. Without any there is no Team tab. */
  places: PaperInTeam[];
  onPlace: (place: PaperInTeam) => void;
  /** A shared note to bring into view on the Team tab. */
  teamFocus: { id: string; key: number } | null;
  highlights: Highlight[];
  notes: MarginNote[];
  backlinks: Backlink[];
  dock: Dock;
  onDock: (dock: Dock) => void;
  width: number;
  onWidth: (width: number) => void;
  onDeleteHighlight: (highlight: Highlight) => void;
  onDeleteNote: (note: MarginNote) => void;
  onUpdateHighlightNote: (highlight: Highlight, note: string) => void;
  onUpdateNote: (note: MarginNote, text: string) => void;
  /** Open the screen where the paper's citation details are corrected. */
  onEditDetails: () => void;
  /** Set right after a delete, so it can be undone. */
  undo: { label: string; run: () => void } | null;
}

const LABELS: Record<Tab, string> = {
  overview: "Overview",
  guide: "Guide",
  ask: "Ask",
  notes: "Notes",
  team: "Team",
};
const TITLES: Record<Tab, string> = {
  overview: "Details, code and data, summaries, abstract and citation",
  guide: "What to know and read before this paper",
  ask: "Ask about the paper, or find its exact sentences (F)",
  notes: "Your highlights and margin notes",
  team: "What your team has shared on this paper",
};
export const MIN_PANEL = 300;
export const MAX_PANEL = 640;
/** Margin notes never get narrower than this (see .marginColumn in globals.css). */
const MIN_MARGIN = 140;

/** How much wider the side panel can get before the widest page and its margin stop fitting. */
function spareWidth(): number {
  const pages = document.querySelector<HTMLElement>(".readerBody > .pages");
  if (!pages) return MAX_PANEL;
  const style = getComputedStyle(pages);
  const inner = pages.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  let needed = 0;
  for (const row of pages.querySelectorAll<HTMLElement>(".pageRow")) {
    const page = row.querySelector<HTMLElement>(".pdfPage");
    const margin = row.querySelector<HTMLElement>(".marginColumn");
    const gap = margin ? parseFloat(getComputedStyle(row).columnGap) || 0 : 0;
    needed = Math.max(needed, (page?.offsetWidth ?? 0) + (margin ? gap + MIN_MARGIN : 0));
  }
  return Math.max(0, inner - needed);
}

/**
 * Which ends of a scrolling row have more in them, so the row can show arrows instead of quietly
 * cutting off tabs. Rechecks when the row resizes, scrolls or gets new children.
 */
function useOverflow(row: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  const [ends, setEnds] = useState({ before: false, after: false });
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const check = () => {
      const before = element.scrollLeft > 1;
      const after = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setEnds((current) => (current.before === before && current.after === after ? current : { before, after }));
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    element.addEventListener("scroll", check, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are what changes the row's content
  }, deps);
  return ends;
}

export function SidePanel(props: SidePanelProps) {
  const [moving, setMoving] = useState<{ x: number; top: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const tabRow = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  const noteCount = props.highlights.length + props.notes.length;
  const tabs: Tab[] = props.places.length ? [...TABS, "team"] : TABS;
  const teamCount = props.places.reduce((sum, place) => sum + place.notes.length, 0);
  // Kept here so an unsent question survives a look at another tab.
  const [question, setQuestion] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const overflow = useOverflow(tabRow, [noteCount, teamCount, tabs.length, props.width]);

  // Keep the open tab in view when the row is too narrow for all of them.
  useEffect(() => {
    document.getElementById(`tab-${props.tab}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.tab, props.width]);

  const scrollTabs = (direction: 1 | -1) => tabRow.current?.scrollBy({ left: direction * 120, behavior: "smooth" });

  // Drag the grip to the other half of the window to move the panel to that side.
  function startMove(event: React.PointerEvent) {
    event.preventDefault();
    const startX = event.clientX;
    dragged.current = false;
    const top = panel.current!.getBoundingClientRect().top;
    const onMove = (move: PointerEvent) => setMoving({ x: move.clientX, top });
    const onUp = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setMoving(null);
      if (Math.abs(up.clientX - startX) < 4) return; // a click, handled by onClick
      dragged.current = true;
      props.onDock(up.clientX < window.innerWidth / 2 ? "left" : "right");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // Drag the inner edge to resize. The panel stops growing once the margin notes beside the
  // pages have shrunk to their narrowest, so it never covers them.
  function startResize(event: React.PointerEvent) {
    event.preventDefault();
    const box = panel.current!.getBoundingClientRect();
    const limit = Math.max(MIN_PANEL, Math.min(MAX_PANEL, box.width + spareWidth()));
    const onMove = (move: PointerEvent) => {
      const width = props.dock === "right" ? box.right - move.clientX : move.clientX - box.left;
      props.onWidth(Math.round(Math.min(limit, Math.max(MIN_PANEL, width))));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function onTabKey(event: React.KeyboardEvent) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const index = tabs.indexOf(props.tab);
    const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    props.onTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  }

  const side = moving ? (moving.x < window.innerWidth / 2 ? "left" : "right") : null;
  return (
    <aside
      ref={panel}
      className={`sidePanel dock-${props.dock}`}
      style={{ "--panel-width": `${props.width}px` } as React.CSSProperties}
      aria-label="Reading companion"
    >
      {side && <div className={`dockPreview ${side}`} style={{ top: moving!.top }} aria-hidden />}
      <div
        className="resizeHandle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        aria-valuemin={MIN_PANEL}
        aria-valuemax={MAX_PANEL}
        aria-valuenow={props.width}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={(event) => {
          const grow = props.dock === "right" ? "ArrowLeft" : "ArrowRight";
          const shrink = props.dock === "right" ? "ArrowRight" : "ArrowLeft";
          if (event.key === grow) props.onWidth(Math.max(props.width, Math.min(MAX_PANEL, props.width + Math.min(20, spareWidth()))));
          if (event.key === shrink) props.onWidth(Math.max(MIN_PANEL, props.width - 20));
        }}
      />
      <div className={`tabs ${overflow.before ? "moreBefore" : ""} ${overflow.after ? "moreAfter" : ""}`}>
        {overflow.before && (
          <button className="iconButton small tabScroll" onClick={() => scrollTabs(-1)} aria-label="Show earlier tabs" title="More tabs">
            <ChevronLeft />
          </button>
        )}
        <div className="tabList" role="tablist" aria-label="Panel" onKeyDown={onTabKey} ref={tabRow}>
          {tabs.map((id) => (
            <button
              key={id}
              role="tab"
              id={`tab-${id}`}
              data-tour={`${id}-tab`}
              aria-selected={props.tab === id}
              aria-controls={`panel-${id}`}
              tabIndex={props.tab === id ? 0 : -1}
              className={props.tab === id ? "active" : ""}
              onClick={() => props.onTab(id)}
              title={TITLES[id]}
            >
              {LABELS[id]}
              {id === "notes" && noteCount > 0 && <span className="tabCount">{noteCount}</span>}
              {id === "team" && teamCount > 0 && <span className="tabCount">{teamCount}</span>}
            </button>
          ))}
        </div>
        {overflow.after && (
          <button className="iconButton small tabScroll" onClick={() => scrollTabs(1)} aria-label="Show more tabs" title="More tabs">
            <ChevronRight />
          </button>
        )}
        <button
          className="iconButton small grip"
          onPointerDown={startMove}
          onClick={() => {
            if (dragged.current) return void (dragged.current = false);
            props.onDock(props.dock === "right" ? "left" : "right");
          }}
          aria-label={`Move panel to the ${props.dock === "right" ? "left" : "right"}`}
          title="Drag (or click) to move this panel to the other side"
        >
          <Grip />
        </button>
      </div>
      {props.kept}
      <div className="panelBody" role="tabpanel" id={`panel-${props.tab}`} aria-labelledby={`tab-${props.tab}`}>
        <ConceptHelp
          key={props.paper.id}
          paperId={props.paper.id}
          level={props.level}
          onAsk={(term) => {
            props.onTab("ask");
            props.onAskMode("ask");
            props.onAsk(`Explain "${term}" and how this paper relies on it.`);
          }}
        >
          {props.tab === "overview" && <OverviewPanel {...props} />}
          {props.tab === "guide" && (
            <GuidePanel
              paper={props.paper}
              level={props.level}
              onLevel={props.onLevel}
              onJump={props.onJump}
            />
          )}
          {props.tab === "ask" && props.citation && (
            <CitedPassageView key={`${props.citation.at} ${props.citation.context}`} citation={props.citation} onAdded={props.onCitedAdded} onBack={props.onCitationClose} />
          )}
          {props.tab === "ask" && !props.citation && props.connecting && (
            <ConnectView
              paperId={props.paper.id}
              selected={props.connecting}
              level={props.level}
              onJump={props.onJump}
              onNote={props.onConnectNote}
              onBack={props.onConnectClose}
            />
          )}
          {props.tab === "ask" && !props.citation && !props.connecting && (
            <AskPanel {...props} question={question} setQuestion={setQuestion} files={files} setFiles={setFiles} />
          )}
          {props.tab === "notes" && <NotesPanel {...props} />}
          {props.tab === "team" && (
            <TeamPanel places={props.places} onChange={props.onPlace} onJump={props.onJump} focus={props.teamFocus} />
          )}
        </ConceptHelp>
      </div>
    </aside>
  );
}

/** The reader's level, shared by explanations, answers, the guide and summaries. */
function LevelSelect({ level, onLevel, compact }: { level: Level; onLevel: (level: Level) => void; compact?: boolean }) {
  return (
    <label className={`levelSelect ${compact ? "compact" : ""}`} title="Explanations and answers are written for this level">
      <span className={compact ? "" : "visuallyHidden"}>Level</span>
      <select value={level} onChange={(event) => onLevel(event.target.value as Level)}>
        {LEVELS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return [
    copied,
    (key, text) => {
      void navigator.clipboard?.writeText(text).then(() => {
        setCopied(key);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(null), 1600);
      });
    },
  ];
}

/** When the paper was added, and why, in the reader's words. */
function WhySaved({ paper, onSave }: { paper: Paper; onSave: (note: string) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="whySaved">
      <p>
        Added <AddedAt at={paper.created_at} />
      </p>
      {editing ? (
        <WhySavedForm label="Why I saved it" initial={paper.saved_note} autoFocus onSave={onSave} onClose={() => setEditing(false)} />
      ) : (
        <>
          {paper.saved_note && <p className="savedNote">{paper.saved_note}</p>}
          <button type="button" className="textButton" onClick={() => setEditing(true)}>
            <Pencil /> {paper.saved_note ? "Edit why I saved it" : "Add why I saved it"}
          </button>
        </>
      )}
    </div>
  );
}

function OverviewPanel({ paper, level, onTab, onSummary, onWhySaved, onJump, onStatus, onEditDetails }: SidePanelProps) {
  const openFolds = useOpenFolds();
  // What was typed here before and never reached the server is saved now.
  const [text, setText] = useState(() => unsavedSummary(paper.id, paper.summary));
  const [saveState, setSaveState] = useState<"saved" | "editing" | "failed">("saved");
  // Both this window and another changed it, so both versions are in the box.
  const [merged, setMerged] = useState(false);
  // What the server has, and what was sent to it without an answer so far.
  const saved = useRef(paper.summary);
  const sending = useRef<string | null>(null);

  // The newest text and save function, for saving later and on the way out.
  const latest = useRef(text);
  const save = useRef(onSummary);
  useEffect(() => {
    latest.current = text;
    save.current = onSummary;
  }, [text, onSummary]);

  /** Sends the newest text, one request at a time, so that an older one never arrives last. */
  const push = useCallback(
    async (retrying = false) => {
      if (sending.current !== null) return;
      let ok = true;
      while (ok && latest.current !== saved.current) {
        const sent = latest.current;
        sending.current = sent;
        const result = await save.current(sent, [saved.current], retrying);
        if (result === "saved") {
          saved.current = sent;
          keepSummary(paper.id, latest.current, sent);
        } else if (result === "failed") {
          ok = false;
        } else {
          // Written in another window meanwhile: neither version is thrown away.
          saved.current = result.theirs;
          latest.current = bothSummaries(result.theirs, latest.current);
          keepSummary(paper.id, latest.current, result.theirs);
          setText(latest.current);
          setMerged(true);
        }
      }
      sending.current = null;
      setSaveState(ok ? "saved" : "failed");
    },
    [paper.id],
  );

  // What was written in another window shows here, unless something is being written here too.
  const refresh = useCallback(async () => {
    const before = saved.current;
    const untouched = () => sending.current === null && saved.current === before && latest.current === before;
    if (!untouched()) return;
    const theirs = await client.paper(paper.id).then((found) => found.summary, () => before);
    if (theirs === before || !untouched()) return;
    saved.current = theirs;
    latest.current = theirs;
    setText(theirs);
    setMerged(false);
  }, [paper.id]);
  useOnReturn(() => void refresh());
  useEffect(() => void refresh(), [refresh]);

  useEffect(() => {
    // Kept in this browser until the server has it.
    keepSummary(paper.id, text, saved.current, sending.current ?? undefined);
    if (text === saved.current && sending.current === null) return setSaveState("saved");
    setSaveState("editing");
    const timer = setTimeout(() => void push(), 800);
    return () => clearTimeout(timer);
  }, [text, paper.id, push]);

  // When the server can't be reached, it is tried again until it can.
  useEffect(() => {
    if (saveState !== "failed") return;
    const retry = () => void push(true);
    const timer = setInterval(retry, 10_000);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [saveState, push]);

  // Leaving the tab, the panel or the paper before that moment has passed saves right away.
  useEffect(() => {
    const flush = () => {
      if (sending.current === null) return void push();
      // The page may be gone before the one under way is answered.
      const last = latest.current;
      if (last !== sending.current) void save.current(last, [saved.current, sending.current], true);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      // One under way carries on with the newest text by itself.
      void push();
    };
  }, [push]);

  const byline = [
    paper.authors.length
      ? paper.authors.length > 3
        ? `${paper.authors.slice(0, 3).join(", ")} et al.`
        : paper.authors.join(", ")
      : "Unknown authors",
    [paper.venue, paper.year].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(" · ");
  const type = entryType(paper);
  const kind = ENTRY_TYPES.find((option) => option.value === type);
  const issue = [paper.volume, paper.issue ? `(${paper.issue})` : ""].filter(Boolean).join(" ");
  const link = paper.doi
    ? `https://doi.org/${paper.doi}`
    : paper.arxiv_id
      ? `https://arxiv.org/abs/${paper.arxiv_id}`
      : paper.source_url;

  return (
    <div className="overviewPanel">
      <header className="overviewHead">
        <h2>
          <MathText text={paper.title} />
        </h2>
        <p className="byline">{byline}</p>
        <label className={`statusSelect status-${paper.reading_status}`}>
          <span className="visuallyHidden">Reading status</span>
          <span className="statusDot" aria-hidden />
          <select value={paper.reading_status} onChange={(event) => onStatus(event.target.value as ReadingStatus)}>
            {(Object.keys(READING_STATUS) as ReadingStatus[]).map((status) => (
              <option key={status} value={status}>
                {READING_STATUS[status]}
              </option>
            ))}
          </select>
        </label>
        <WhySaved paper={paper} onSave={onWhySaved} />
      </header>

      <FeatureLink
        icon={<BookIcon />}
        title="Before you read"
        text="The concepts to know and the papers to read first."
        onClick={() => onTab("guide")}
      />

      <Fold id="details" title="Paper details">
        <dl className="details">
          {paper.authors.length > 0 && (
            <>
              <dt>Authors</dt>
              <dd>{paper.authors.join(", ")}</dd>
            </>
          )}
          <dt>Type</dt>
          <dd>{kind?.label ?? "Paper"}</dd>
          {paper.venue && (
            <>
              <dt>{kind?.venueLabel ?? "Venue"}</dt>
              <dd>{paper.venue}</dd>
            </>
          )}
          <dt>Year</dt>
          <dd>{paper.year ?? "—"}</dd>
          {issue && (
            <>
              <dt>Volume</dt>
              <dd>{issue}</dd>
            </>
          )}
          {paper.page_range && (
            <>
              <dt>Pages</dt>
              <dd>{paper.page_range.replace("-", "–")}</dd>
            </>
          )}
          {paper.publisher && (
            <>
              <dt>Publisher</dt>
              <dd>{paper.publisher}</dd>
            </>
          )}
          <dt>Length</dt>
          <dd>
            {paper.page_count} {paper.page_count === 1 ? "page" : "pages"}
          </dd>
          {paper.arxiv_id && (
            <>
              <dt>arXiv</dt>
              <dd>
                <a href={`https://arxiv.org/abs/${paper.arxiv_id}`} target="_blank" rel="noreferrer">
                  {paper.arxiv_id}
                </a>
              </dd>
            </>
          )}
          {paper.doi && (
            <>
              <dt>DOI</dt>
              <dd>
                <a href={`https://doi.org/${paper.doi}`} target="_blank" rel="noreferrer">
                  {paper.doi}
                </a>
              </dd>
            </>
          )}
          {!paper.arxiv_id && !paper.doi && link && (
            <>
              <dt>Source</dt>
              <dd>
                <a href={link} target="_blank" rel="noreferrer">
                  {new URL(link).hostname}
                </a>
              </dd>
            </>
          )}
        </dl>
        <button type="button" className="textButton detailsEdit" onClick={onEditDetails}>
          <Pencil /> Edit details
        </button>
      </Fold>

      <PaperResources key={paper.id} paperId={paper.id} onJump={onJump} />

      <Fold id="ai-summary" title="AI summary">
        <StructuredSummaryView
          paper={paper}
          level={level}
          onJump={onJump}
          onCopy={(markdown) => {
            setText((current) => (current.trim() ? `${current.trim()}\n\n---\n\n${markdown}` : markdown));
            openFolds("my-summary");
          }}
        />
      </Fold>

      <Fold
        id="my-summary"
        title="My summary"
        aside={
          <span className="saveState" role="status">
            {saveState === "saved" ? (
              text.trim() ? (
                <>
                  <Check /> Saved
                </>
              ) : null
            ) : saveState === "failed" ? (
              "Not saved yet. Trying again…"
            ) : (
              "Saving…"
            )}
          </span>
        }
      >
        <NoteEditor
          label="My summary"
          value={text}
          onChange={(next) => {
            setText(next);
            setMerged(false);
          }}
          rows={6}
          placeholder="Summarize the paper in your own words. Markdown, equations and [[links]] to other papers work here."
        />
        {merged && (
          <p className="hint" role="status">
            This summary was also changed in another window. Both versions are above.
          </p>
        )}
        {paper.summary.trim() && <ShareToggle kind="summary" noteId={paper.id} />}
        <CompareTake paperId={paper.id} take={text} level={level} onJump={onJump} />
      </Fold>

      <Fold id="abstract" title="Abstract">
        {paper.abstract ? (
          <>
            <p className="abstract">
              <MathText text={paper.abstract} />
            </p>
            <p className="hint">From the paper&rsquo;s online record. The PDF can be a newer version, so take numbers and quotes from the PDF.</p>
          </>
        ) : <p className="hint">No abstract on record for this paper.</p>}
      </Fold>

      <Fold id="cite" title="Cite this paper" lazy>
        <CiteTools paper={paper} onEdit={onEditDetails} />
      </Fold>

      <Fold id="credits" title="Credits used" lazy>
        <PaperCostView paperId={paper.id} />
      </Fold>
    </div>
  );
}

const levelLabel = (level?: Level) => LEVELS.find((l) => l.value === level)?.label;

function ExplainRequestCard({
  label,
  page,
  source,
  image,
  question,
  onJump,
}: {
  label: string;
  page?: number | null;
  source?: string;
  image?: string;
  question?: string | null;
  onJump: (page: number) => void;
}) {
  return (
    <div className="explainRequest">
      <p className="label">
        {question ? "Asked about" : "Explain"}: {label}
        {page ? (
          <>
            {", "}
            <button className="pageRef inline" onClick={() => onJump(page)} title="Go to this page">
              p. {page}
            </button>
          </>
        ) : null}
      </p>
      {image && (
        // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
        <img className="snipPreview" src={image} alt={`The ${label.toLowerCase()} you chose`} />
      )}
      {source && !image && <blockquote className="sourceText">{source}</blockquote>}
      {question && <p className="askedQuestion">{question}</p>}
    </div>
  );
}

function QuoteCards({
  citations,
  onJump,
  onFollowUp,
}: {
  citations: Citation[];
  onJump: (page: number, quote?: string, pageEnd?: number | null) => void;
  onFollowUp?: () => void;
}) {
  const [copied, copy] = useCopy();
  if (!citations.length) return <p className="nothingFound">Nothing in this paper answers this.</p>;
  return (
    <div className="quoteCards">
      {citations.map((citation, index) => (
        <figure key={index} className="quoteCard">
          <div className="quoteHead">
            <span>{citations.length > 1 ? `Exact quote ${index + 1} of ${citations.length}` : "Exact quote"}</span>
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

/** Says that an answer is one the reader got before, and lets them have a new one. */
function SavedAnswer({ message, onAgain }: { message: ChatMessage; onAgain: () => void }) {
  if (!message.extra.reused_from) return null;
  return (
    <p className="hint savedAnswer">
      You asked this before. This is the answer from {ANSWERED_AT.format(new Date(message.extra.reused_from))}.{" "}
      <button type="button" className="textButton" onClick={onAgain}>
        Ask again
      </button>
    </p>
  );
}

function AttachmentChips({ names, onRemove }: { names: string[]; onRemove?: (index: number) => void }) {
  if (!names.length) return null;
  return (
    <ul className="attachmentChips" aria-label="Attached documents">
      {names.map((name, index) => (
        <li key={`${name}-${index}`}>
          <Paperclip />
          <span className="chipName" title={name}>
            {name}
          </span>
          {onRemove && (
            <button type="button" className="chipRemove" aria-label={`Remove ${name}`} onClick={() => onRemove(index)}>
              <Close />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

// Until the first words arrive.
const ANSWER_STEPS = [
  { key: "reading", label: "Reading the paper", seconds: 3 },
  { key: "thinking", label: "Finding what answers your question", seconds: 5 },
  { key: "writing", label: "Preparing the answer", seconds: 3 },
];
const EXPLAIN_STEPS = [
  { key: "reading", label: "Reading the paper around it", seconds: 3 },
  { key: "thinking", label: "Working out what it means here", seconds: 5 },
  { key: "writing", label: "Preparing the explanation", seconds: 3 },
];
const FIND_STEPS = [
  { key: "reading", label: "Reading the paper", seconds: 2 },
  { key: "finding", label: "Looking for sentences that answer this", seconds: 3 },
];

/** An answer while it is being written, then how far it is. Its quotes are checked at the end. */
function AnswerInProgress({ turn, answer, onGrow }: { turn: QueuedTurn; answer: LiveAnswerStore; onGrow: () => void }) {
  const live = useSyncExternalStore(answer.subscribe, answer.get, () => null);
  // Only the short version of a novice's explanation is shown as it is written, as afterwards.
  const { text: written, longer } = shortVersionSoFar(live?.id === turn.id ? live.text : "");
  const text = showable(written);
  const doing = live?.id === turn.id ? live.doing : undefined;

  useEffect(() => {
    if (text) onGrow();
  }, [text, onGrow]);

  return (
    <>
      {text && (
        // Read out once, when it is complete, and not word by word.
        <div className="message assistant live" aria-live="off">
          <Markdown text={text} />
        </div>
      )}
      {written ? (
        <p className="turnStatus live" role="status">
          <span className="spinner" aria-hidden />
          {longer ? "That is the short version. Writing the longer one…" : "Writing. Quotes from the paper come last."}
        </p>
      ) : doing ? (
        <p className="turnStatus live" role="status">
          <span className="spinner" aria-hidden />
          {doing}…
        </p>
      ) : (
        <WorkProgress steps={turn.kind === "explain" ? EXPLAIN_STEPS : ANSWER_STEPS} />
      )}
      <div data-live-end />
    </>
  );
}

/** What was asked: a question, or a passage or picture to explain. */
function TurnRequest({ turn, onJump }: { turn: PendingTurn; onJump: (page: number) => void }) {
  if (turn.kind === "explain")
    return (
      <ExplainRequestCard
        label={turn.label ?? "Passage"}
        page={turn.page}
        source={turn.text}
        image={turn.image}
        question={turn.question}
        onJump={onJump}
      />
    );
  return (
    <>
      {turn.focus && <blockquote className="sourceText">{clip(turn.focus, 400)}</blockquote>}
      <p>{turn.text}</p>
      <AttachmentChips names={turn.attachments ?? []} />
    </>
  );
}

function NoAnswer({ reason, onRetry, onDrop }: { reason: string; onRetry: () => void; onDrop: () => void }) {
  return (
    <>
      <p className="error" role="alert">
        {reason}
      </p>
      <p className="turnStatus">
        <button type="button" className="textButton" onClick={onRetry}>
          Try again
        </button>
        <button type="button" className="textButton" onClick={onDrop}>
          Remove
        </button>
      </p>
    </>
  );
}

/** How far a marker in the chat is hidden below the question box, which covers the panel's end. */
function hiddenBelow(marker: Element): number {
  const chat = marker.closest(".chatPanel");
  const form = chat?.querySelector(".askForm");
  if (!chat?.parentElement || !form) return 0;
  return marker.getBoundingClientRect().bottom - (chat.parentElement.getBoundingClientRect().bottom - form.clientHeight);
}

function reveal(marker: Element | null | undefined): void {
  const below = marker ? hiddenBelow(marker) : 0;
  if (below > 0) marker!.closest(".panelBody")?.scrollBy({ top: below });
}

/**
 * Keeps the newest part of the chat in view as it grows. A reader who scrolls up to read is left
 * alone until they come back down.
 */
function useFollowChat(endRef: React.RefObject<HTMLDivElement | null>) {
  const followingRef = useRef(true);

  useEffect(() => {
    const panel = endRef.current?.closest(".panelBody");
    if (!panel) return;
    const onScroll = () => {
      const marker = panel.querySelector("[data-live-end]") ?? endRef.current;
      if (marker) followingRef.current = hiddenBelow(marker) < 40;
    };
    panel.addEventListener("scroll", onScroll, { passive: true });
    return () => panel.removeEventListener("scroll", onScroll);
  });

  /** The answer being written has grown. */
  const onGrow = useCallback(() => {
    if (followingRef.current) reveal(endRef.current?.parentElement?.querySelector("[data-live-end]"));
  }, [endRef]);
  /** Something was sent or answered. What the reader has just sent is always shown. */
  const onChange = useCallback(
    (sent: boolean) => {
      if (sent) followingRef.current = true;
      if (followingRef.current) reveal(endRef.current);
    },
    [endRef],
  );
  return { onGrow, onChange };
}

function AskPanel({
  paper,
  level,
  onLevel,
  chat,
  liveAnswer,
  askMode,
  onAskMode,
  attached,
  attachedLabel,
  attachedImage,
  onClearAttached,
  onAsk,
  citing,
  citeFailed,
  onCite,
  onCiteDropped,
  onFollowUp,
  onCancelQueued,
  onRetry,
  onFailedDropped,
  onChangesUndone,
  onExplainAttached,
  onClearChat,
  onJump,
  ownModel,
  answeredBy,
  onPlan,
  hardHint,
  passagesFirst,
  onModel,
  question,
  setQuestion,
  files,
  setFiles,
}: SidePanelProps & {
  question: string;
  setQuestion: (question: string) => void;
  files: Attachment[];
  setFiles: React.Dispatch<React.SetStateAction<Attachment[]>>;
}) {
  const [showMemory, setShowMemory] = useState(false);
  // Answers come from this paper only unless the reader lets in outside papers.
  const [outside, setOutside] = useState(false);
  // For one question at a time: it costs several times as much, so it is not left on by accident.
  const [hard, setHard] = useState(false);
  const [reading, setReading] = useState(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const { queue, failed, images, messages } = chat;
  const busy = queue.length > 0;
  const cite = askMode === "cite";
  const hasAttached = attached !== null || attachedImage !== null;

  const { onGrow, onChange } = useFollowChat(end);
  const requests = queue.length + citing.length;
  const lastRequests = useRef(0);
  useEffect(() => {
    onChange(requests > lastRequests.current);
    lastRequests.current = requests;
  }, [messages.length, requests, failed.length, citeFailed.length, onChange]);

  useEffect(() => {
    box.current?.focus();
  }, [askMode]);

  async function attach(list: FileList | null) {
    if (!list?.length) return;
    setFileError(null);
    const room = MAX_ATTACHMENTS - files.length;
    const picked = Array.from(list).slice(0, Math.max(0, room));
    if (list.length > room) setFileError(`Up to ${MAX_ATTACHMENTS} documents per question.`);
    setReading((n) => n + picked.length);
    for (const file of picked) {
      try {
        const read = await readAttachment(file);
        setFiles((current) => [...current, read]);
      } catch (caught) {
        setFileError(caught instanceof AttachmentError ? caught.message : `${file.name} could not be read.`);
      } finally {
        setReading((n) => n - 1);
      }
    }
  }

  function send() {
    const text = question.trim();
    if (!text) return;
    setQuestion("");
    if (cite) {
      onCite(text);
      return;
    }
    onAsk(text, { outside, hard, attachments: files.length ? files : undefined });
    setHard(false);
    setFiles([]);
    setFileError(null);
  }

  if (showMemory) return <MemoryView paper={paper} onBack={() => setShowMemory(false)} />;

  // Each answer follows its question; pair them for "Ask about these sentences" and for asking again.
  const questionOf = (index: number, kind: ChatMessage["kind"]) => {
    for (let i = index - 1; i >= 0; i -= 1) if (messages[i].kind === kind && messages[i].role === "user") return messages[i];
    return null;
  };
  const askAgain = (asked: ChatMessage) =>
    onAsk(asked.content, {
      outside: asked.extra.outside,
      hard: asked.extra.hard,
      focus: asked.extra.focus,
      fresh: true,
    });

  return (
    <div className="chatPanel">
      <div className="chatHead">
        <LevelSelect level={level} onLevel={onLevel} compact />
        <span className="pushRight chatHeadActions">
          <button className="textButton quiet" onClick={() => setShowMemory(true)} title="What the assistant remembers about this paper">
            Memory
          </button>
          {messages.length > 0 && (
            <ConfirmButton label="Clear" question="Clear this conversation?" confirmLabel="Clear" onConfirm={onClearChat} />
          )}
        </span>
      </div>
      {answeredBy && (
        <p className="answeredBy">
          <button className="textButton quiet" onClick={onModel} title="Change the AI model or its effort">
            {answeredBy}
          </button>
          {onPlan && (
            <span>
              Using ChatGPT plan.{" "}
              <a href={PLAN_USAGE_URL} target="_blank" rel="noreferrer">
                Manage usage
              </a>
            </span>
          )}
        </p>
      )}
      <div className="messages" aria-live="polite">
        {messages.length === 0 && !busy && citing.length + failed.length + citeFailed.length === 0 && (
          <div className="emptyPanel">
            <h2>Ask about this paper</h2>
            <p>
              <strong>Ask</strong> explains and answers in plain words, quoting the sentences it relies on.{" "}
              <strong>Find</strong> returns only the paper&apos;s own sentences, so you can check a claim yourself.
            </p>
            <p className="hint">
              Select text in the paper and choose Explain, or press S and click an equation or figure. Attach your own notes or
              PDFs to compare them with the paper.
            </p>
            <p className="hint">
              Ask can also do things for you: file this paper in a folder, put it on a reading map, or find related papers and
              add them.
            </p>
          </div>
        )}
        {messages.map((message, index) => {
          if (message.kind === "cite") {
            if (message.role === "user")
              return (
                <div key={message.id} className="message user cite">
                  <span className="modeTag">Find</span>
                  <p>{message.content}</p>
                </div>
              );
            const asked = questionOf(index, "cite");
            return (
              <div key={message.id} className="message assistant cite">
                <QuoteCards
                  citations={message.citations}
                  onJump={onJump}
                  onFollowUp={asked && message.citations.length ? () => onFollowUp(asked.content, message.citations) : undefined}
                />
                {asked && <SavedAnswer message={message} onAgain={() => onCite(asked.content, true)} />}
              </div>
            );
          }
          const asked = message.role === "assistant" && message.kind === "chat" ? questionOf(index, "chat") : null;
          return (
            <div key={message.id} className={`message ${message.role} ${message.kind}`}>
              {message.role === "user" && message.kind === "explain" ? (
                <ExplainRequestCard
                  label={message.extra.label ?? "Passage"}
                  page={message.extra.page_number}
                  source={message.extra.source}
                  image={images[message.id]}
                  question={message.extra.question}
                  onJump={onJump}
                />
              ) : message.role === "assistant" ? (
                <>
                  <Answer text={message.content} citations={message.citations} onJump={onJump} />
                  {message.extra.changes && (
                    <ChangesList
                      messageId={message.id}
                      changes={message.extra.changes}
                      onUndone={(changes) => onChangesUndone(message.id, changes)}
                    />
                  )}
                  {!!message.extra.unverified_quotes && (
                    <p className="hint">
                      {message.extra.unverified_quotes} quote{message.extra.unverified_quotes > 1 ? "s" : ""} the AI gave could
                      not be found word for word in the paper and {message.extra.unverified_quotes > 1 ? "were" : "was"} removed.
                    </p>
                  )}
                  {asked && <SavedAnswer message={message} onAgain={() => askAgain(asked)} />}
                  <ShareToggle kind="answer" noteId={message.id} />
                </>
              ) : (
                <>
                  {message.extra.focus && <blockquote className="sourceText">{clip(message.extra.focus, 400)}</blockquote>}
                  <p>{message.content}</p>
                  <AttachmentChips names={message.extra.attachments ?? []} />
                  {message.extra.outside && <p className="scopeTag">Outside papers allowed</p>}
                  {message.extra.hard && <p className="hint">Asked to think harder</p>}
                </>
              )}
            </div>
          );
        })}
        {queue.map((turn, index) => (
          <Fragment key={turn.id}>
          <div className={`message user ${turn.kind} queued ${index === 0 ? "active" : "waiting"}`}>
            <TurnRequest turn={turn} onJump={onJump} />
            {index > 0 && (
              <p className="turnStatus" role="status">
                <span className="queueBadge">{ordinal(index)} in line</span>
                Waits for the answer above
                <button type="button" className="textButton" onClick={() => onCancelQueued(turn.id)}>
                  Cancel
                </button>
              </p>
            )}
          </div>
          {index === 0 && <AnswerInProgress turn={turn} answer={liveAnswer} onGrow={onGrow} />}
          </Fragment>
        ))}
        {citing.map((pending, index) => (
          <div key={`cite-${index}`} className="message user cite queued active">
            <span className="modeTag">Find</span>
            <p>{pending}</p>
            <WorkProgress steps={FIND_STEPS} />
          </div>
        ))}
        {failed.map((turn) => (
          <div key={turn.id} className={`message user ${turn.kind} queued`}>
            <TurnRequest turn={turn} onJump={onJump} />
            <NoAnswer reason={turn.reason} onRetry={() => onRetry(turn.id)} onDrop={() => onFailedDropped(turn.id)} />
          </div>
        ))}
        {citeFailed.map(({ question: asked, reason }) => (
          <div key={`failed-${asked}`} className="message user cite queued">
            <span className="modeTag">Find</span>
            <p>{asked}</p>
            <NoAnswer
              reason={reason}
              onRetry={() => {
                onCiteDropped(asked);
                onCite(asked);
              }}
              onDrop={() => onCiteDropped(asked)}
            />
          </div>
        ))}
        <div ref={end} />
      </div>
      <form
        className={`askForm ${cite ? "citeMode" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
        onDragOver={(event) => {
          if (!cite && event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (cite || !event.dataTransfer.files.length) return;
          event.preventDefault();
          void attach(event.dataTransfer.files);
        }}
      >
        {busy && !cite && (
          <p className="queueBar" role="status">
            <span className="spinner" aria-hidden />
            {queue.length === 1
              ? "Working on 1 request. You can keep asking; new ones wait their turn."
              : `Working on 1 request, ${queue.length - 1} waiting. They run in order.`}
          </p>
        )}
        <p className="modeHint">
          {cite
            ? "Find returns exact sentences from this paper, with their pages. No AI wording."
            : outside
              ? "Answers may bring in other papers, marked as outside the paper."
              : "Answers use this paper only and quote the sentences they rely on."}
        </p>
        {hasAttached && !cite && (
          <p className="focusChip">
            {attachedImage && (
              // eslint-disable-next-line @next/next/no-img-element -- a local data: URL
              <img className="focusThumb" src={attachedImage} alt="The snipped region" />
            )}
            {attachedLabel ? (
              <>
                <span className="focusSource" title={attachedLabel}>
                  {attachedLabel}
                </span>
                {attached && <span className="focusText">{clip(attached, 140)}</span>}
              </>
            ) : (
              <>
                About: <q>{clip(attached ?? "", 140)}</q>
              </>
            )}
            <button type="button" className="textButton" onClick={onClearAttached} aria-label={attachedImage ? "Remove this snip" : "Remove this passage"}>
              ×
            </button>
          </p>
        )}
        {!cite && <AttachmentChips names={files.map((f) => f.name)} onRemove={(index) => setFiles((current) => current.filter((_, i) => i !== index))} />}
        {reading > 0 && (
          <p className="hint" role="status">
            <span className="spinner" aria-hidden /> Reading {reading === 1 ? "the file" : `${reading} files`}…
          </p>
        )}
        {fileError && (
          <p className="error" role="alert">
            {fileError}
          </p>
        )}
        {passagesFirst && !cite && !hasAttached && <MatchingPassages paperId={paper.id} question={question} onJump={onJump} />}
        <div className="composer">
          <textarea
            ref={box}
            aria-label={cite ? "Find a passage in this paper" : "Ask about this paper"}
            rows={2}
            value={question}
            maxLength={cite ? 1000 : 4000}
            placeholder={
              cite
                ? "Find a passage, e.g. “How is the loss defined?”"
                : attachedImage
                  ? "Ask about this snip, e.g. does it support the authors' claim?"
                  : hasAttached
                  ? "Ask about this passage, or press Explain…"
                  : "Ask about this paper…"
            }
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !isComposing(event)) {
                event.preventDefault();
                send();
              }
            }}
          />
          <div className="composerBar">
            <span className="segmented" role="radiogroup" aria-label="Mode">
              {(["ask", "cite"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={askMode === value}
                  className={askMode === value ? "active" : ""}
                  onClick={() => onAskMode(value)}
                  title={value === "ask" ? "Explain and answer, citing the paper" : "Only the paper's own sentences (F)"}
                >
                  {value === "ask" ? "Ask" : "Find"}
                </button>
              ))}
            </span>
            {!cite && (
              <>
                <button
                  type="button"
                  className="iconButton small"
                  onClick={() => fileInput.current?.click()}
                  disabled={files.length >= MAX_ATTACHMENTS}
                  aria-label="Attach a document"
                  title="Attach a PDF or text file to this question"
                >
                  <Paperclip />
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  hidden
                  multiple
                  accept="application/pdf,.pdf,.txt,.md,.markdown,.tex,.bib,.csv,.tsv,.json,text/*"
                  onChange={(event) => {
                    void attach(event.target.files);
                    event.target.value = "";
                  }}
                />
                <label className="scopeToggle" title="Answers use only this paper. Tick to let this question bring in other papers and outside knowledge.">
                  <input type="checkbox" checked={outside} onChange={(event) => setOutside(event.target.checked)} />
                  Outside papers
                </label>
                {!ownModel && (
                  <label className="scopeToggle" title={hardHint}>
                    <input type="checkbox" checked={hard} onChange={(event) => setHard(event.target.checked)} />
                    Think harder
                  </label>
                )}
              </>
            )}
            <span className="pushRight composerActions">
              {!cite && hasAttached && (
                <button
                  type="button"
                  className={`button small ${!question.trim() ? "primary" : ""}`}
                  onClick={onExplainAttached}
                  title={attachedImage ? "Explain the snip" : "Explain the attached passage"}
                >
                  Explain
                </button>
              )}
              <button
                className="iconButton small send"
                type="submit"
                disabled={!question.trim() || reading > 0}
                aria-label={cite ? "Find sentences" : busy ? "Ask next" : "Send"}
                title={cite ? "Find sentences (Enter)" : busy ? "Adds your question to the queue" : "Send (Enter)"}
              >
                <ArrowRight />
              </button>
            </span>
          </div>
        </div>
      </form>
    </div>
  );
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

function ordinal(index: number): string {
  if (index === 1) return "Next";
  const suffix = index === 2 ? "nd" : index === 3 ? "rd" : "th";
  return `${index}${suffix}`;
}

function MemoryView({ paper, onBack }: { paper: Paper; onBack: () => void }) {
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [readingNotes, setReadingNotes] = useState("");
  const [notes, setNotes] = useState("");
  // Null until the saved notes are here: before that, saving would replace them unseen.
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept in this browser until saved, the way an unsaved summary is.
  const draft = `${paper.id}.memory`;

  useEffect(() => {
    client.memory(paper.id).then(
      (memory) => {
        setMarkdown(memory.markdown);
        setReadingNotes(memory.reading_notes);
        // Something may have been typed while this was loading.
        setNotes((typed) => bothSummaries(unsavedSummary(draft, memory.notes), typed));
        setSaved(memory.notes);
      },
      (caught: Error) => setError(caught.message),
    );
  }, [paper.id, draft]);

  useEffect(() => {
    if (saved !== null) keepSummary(draft, notes, saved);
  }, [draft, notes, saved]);

  function save() {
    if (saved === null) return;
    client.updateMemory(paper.id, notes).then(
      (memory) => {
        setError(null);
        setMarkdown(memory.markdown);
        setSaved(memory.notes);
        // Saved without the blank lines around it; what was typed meanwhile stays.
        setNotes((now) => (now === notes ? memory.notes : now));
      },
      (caught: Error) => setError(caught.message),
    );
  }

  return (
    <div className="memoryPanel">
      <div className="chatHead">
        <button className="textButton" onClick={onBack}>
          ← Back to chat
        </button>
        <a className="textButton" href={memoryUrl(paper.id)} download title="Download memory.md">
          <Download /> memory.md
        </a>
      </div>
      <p className="hint">
        The assistant reads this Markdown file before every explanation and answer about this paper, so the
        explanations and the chat remember each other. Older messages are shortened for it. Add notes for it below: your background, why you are reading
        the paper, or how you like answers written.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <NoteEditor
        label="Notes for the assistant"
        value={notes}
        onChange={setNotes}
        rows={6}
        placeholder="For example: I'm a chemistry PhD student, new to quantum computing. Keep answers short."
        onSubmit={save}
      />
      <div className="panelActions">
        <button className="button primary" disabled={saved === null || notes === saved} onClick={save}>
          Save notes
        </button>
        {saved !== null && notes !== saved && <span className="hint">Not saved yet. Kept in this browser until you save.</span>}
      </div>
      {readingNotes && (
        <details className="memoryFile">
          <summary>IntuitRead&apos;s reading notes on this paper</summary>
          <Markdown text={readingNotes} />
        </details>
      )}
      {markdown && (
        <details className="memoryFile">
          <summary>View the whole file</summary>
          <pre>{markdown}</pre>
        </details>
      )}
    </div>
  );
}


const SECTIONS: Array<{ id: SummarySection; title: string }> = [
  { id: "topic", title: "For your topic" },
  { id: "problem", title: "Problem" },
  { id: "method", title: "Method" },
  { id: "results", title: "Key results" },
  { id: "limitations", title: "Limitations" },
];

const NOTHING_CITED: Partial<Record<SummarySection, string>> = {
  topic: "The AI found nothing it could cite in this paper that bears directly on this topic.",
  limitations: "The paper states no limitations that could be cited.",
};

const pagesOf = (paper: Paper) => `${paper.page_count} page${paper.page_count === 1 ? "" : "s"}`;

/** The structured summary as Markdown for the reader's own summary, page references kept. */
function summaryMarkdown(found: StructuredSummary): string {
  return SECTIONS.map(({ id, title }) => {
    const points = found.points.filter((p) => p.section === id);
    if (!points.length) return "";
    const lines = points.map((p) => `- ${p.text} (${[...new Set(p.citations.map(pageLabel))].join(", ")})`);
    return `### ${title}\n\n${lines.join("\n")}`;
  })
    .filter(Boolean)
    .join("\n\n");
}


/** Offers to have the stronger model write a first draft again. */
function GoDeeper({ what, onClick }: { what: string; onClick: () => void }) {
  return (
    <p className="levelNote">
      This {what} is a quick first draft.{" "}
      <button className="textButton" onClick={onClick} title="Has the stronger model read the paper and write it again">
        Go deeper
      </button>
    </p>
  );
}

/** Problem, method, key results and limitations: written when the reader asks (one AI call) and
 * saved. Every point carries the paper's own sentences; uncited points never reach the page. */
function StructuredSummaryView({
  paper,
  level,
  onJump,
  onCopy,
}: {
  paper: Paper;
  level: Level;
  onJump: (page: number, quote?: string, pageEnd?: number | null) => void;
  onCopy: (markdown: string) => void;
}) {
  const paperId = paper.id;
  const topicNow = useResearchTopic(paper);
  const [found, setFound] = useState<StructuredSummary | null>(null);
  const [state, setState] = useState<"loading" | "none" | "working" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // The Guide may explain a term that the summary uses and does not.
  const [guideTerms, setGuideTerms] = useState<Term[]>([]);
  const terms = useMemo(() => mergeTerms(found?.terms ?? [], guideTerms), [found, guideTerms]);
  const started = useRef(false);

  // Written again, it stays as deep as it was.
  async function work(forLevel: Level, deeper = found !== null && !found.first_draft) {
    setState("working");
    setError(null);
    try {
      setFound(await client.writeStructuredSummary(paperId, forLevel, deeper));
      setState("ready");
    } catch (caught) {
      setError((caught as Error).message);
      // What was written before is still there to read.
      setState(found ? "ready" : "error");
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    client
      .structuredSummary(paperId)
      .then(async (saved) => {
        let written = saved;
        if (!written && (await client.prep(paperId)).writing.summary) {
          // Asked for before the reader left this page.
          setState("working");
          written = await client.awaitStructuredSummary(paperId);
        }
        setFound(written);
        setState(written ? "ready" : "none");
      })
      .catch((caught: Error) => {
        setError(caught.message);
        setState("error");
      });
    client.prerequisites(paperId).then(
      (guide) => setGuideTerms(guide?.concepts ?? []),
      () => undefined,
    );
    // Runs once per paper; a level change offers a redo instead of spending a call by itself.
     
  }, [paperId]);

  useOnReturn(() => {
    if (state !== "none" && state !== "ready") return;
    client.structuredSummary(paperId).then(
      (saved) => {
        if (!saved || saved.created_at === found?.created_at) return;
        setFound(saved);
        setState((now) => (now === "none" ? "ready" : now));
      },
      () => undefined,
    );
  });

  if (state === "loading") return <p className="hint">Loading…</p>;
  if (state === "none")
    return (
      <div className="summaryStart">
        <p className="hint">
          Problem, method, key results and limitations, with every point tied to the paper&apos;s own sentences.
          Written by AI in about 20 seconds, then saved.
        </p>
        <TopicHint now={topicNow} />
        <button className="button small" onClick={() => void work(level)}>
          Write the summary
        </button>
        <CreditHint credits={TYPICAL.summary} />
      </div>
    );
  if (state === "working")
    return (
      <WriteProgress
        paperId={paperId}
        what="summary"
        steps={[
          { key: "reading", label: `Reading the text of ${pagesOf(paper)}`, seconds: 4 },
          { key: "writing", label: "Writing the problem, method, results and limitations", seconds: 16 },
          { key: "checking", label: "Checking every point against the paper", seconds: 1 },
        ]}
      />
    );
  if (state === "error" || !found)
    return (
      <div className="structuredSummary">
        <p className="error" role="alert">
          {error ?? "Something went wrong."}
        </p>
        <button className="button" onClick={() => void work(level)}>
          Try again
        </button>
      </div>
    );

  return (
    <section className="structuredSummary" aria-label="Structured summary">
      <div className="chatHead">
        <span className="hint">Every point is cited. Level: {levelLabel(found.level)}.{found.by_assistant && " By your own assistant."}</span>
        <button
          className="textButton"
          onClick={() => void work(level)}
          title={found.level === level ? "Write it again" : `Redo at the ${levelLabel(level)} level, set in the toolbar`}
        >
          {found.level === level ? "Refresh" : `Redo at ${levelLabel(level)} level`}
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {found.first_draft && <GoDeeper what="summary" onClick={() => void work(found.level, true)} />}
      <TopicChanged now={topicNow} written={found.topic} onAgain={() => void work(level)} />
      {SECTIONS.map(({ id, title }) => {
        const points = found.points.filter((p) => p.section === id);
        if (id === "topic" && !found.topic) return null;
        return (
          <Fold key={id} id={`ai-summary-${id}`} title={title} plain defaultOpen>
            {id === "topic" && found.topic && <TopicLine topic={found.topic} now={topicNow} />}
            {points.length === 0 ? (
              <p className="hint">{NOTHING_CITED[id] ?? "Nothing citable found."}</p>
            ) : (
              <ul className="summaryPoints">
                {points.map((point, index) => {
                  const key = `${id}-${index}`;
                  const refs = point.citations.filter((c, at, all) => all.findIndex((other) => pageLabel(other) === pageLabel(c)) === at);
                  return (
                    <li key={key}>
                      <TermText text={point.text} terms={terms} />
                      <span className="pointRefs">
                        {refs.map((ref) => (
                          <button
                            key={pageLabel(ref)}
                            className="pageRef"
                            onClick={() => onJump(ref.page_number, ref.quote, ref.page_end)}
                            title="Go to the supporting sentence"
                          >
                            {pageLabel(ref)}
                          </button>
                        ))}
                        <button
                          className="textButton"
                          aria-expanded={open === key}
                          onClick={() => setOpen(open === key ? null : key)}
                        >
                          {open === key ? "Hide quotes" : "Quotes"}
                        </button>
                      </span>
                      {open === key && <Citations citations={point.citations} onJump={onJump} />}
                    </li>
                  );
                })}
              </ul>
            )}
          </Fold>
        );
      })}
      <TermList terms={terms} />
      {found.dropped > 0 && (
        <p className="hint">
          {found.dropped} point{found.dropped > 1 ? "s" : ""} the AI wrote could not be matched to a sentence in the paper,
          so {found.dropped > 1 ? "they were" : "it was"} left out.
        </p>
      )}
      <div className="panelActions">
        <button className="button small" onClick={() => onCopy(summaryMarkdown(found))}>
          Copy into my summary
        </button>
      </div>
    </section>
  );
}

type NoteFilter = "all" | "margin" | "highlights";

function NotesPanel({
  highlights,
  notes,
  backlinks,
  onJump,
  onDeleteHighlight,
  onDeleteNote,
  onUpdateHighlightNote,
  onUpdateNote,
  undo,
}: SidePanelProps) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [query, setQuery] = useState("");
  const items = useMemo(
    () =>
      [
        ...highlights.map((h) => ({ kind: "highlight" as const, id: h.id, page: h.page_number, y: h.rects[0]?.y ?? 0, h })),
        ...notes.map((n) => ({ kind: "note" as const, id: n.id, page: n.page_number, y: n.y, n })),
      ].sort((a, b) => a.page - b.page || a.y - b.y),
    [highlights, notes],
  );
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((item) => {
    if (filter === "margin" && item.kind !== "note") return false;
    if (filter === "highlights" && item.kind !== "highlight") return false;
    const text = (item.kind === "highlight" ? `${item.h.quote} ${item.h.note}` : item.n.text).toLowerCase();
    return words.every((word) => text.includes(word));
  });

  function save(item: (typeof items)[number]) {
    if (!editing) return;
    if (item.kind === "highlight") onUpdateHighlightNote(item.h, editing.text);
    else if (editing.text.trim()) onUpdateNote(item.n, editing.text);
    setEditing(null);
  }

  const draftKey = (item: (typeof items)[number]) => (item.kind === "highlight" ? highlightDraft(item.id) : marginDraft(item.id));
  function cancel(item: (typeof items)[number]) {
    dropDraft(draftKey(item));
    setEditing(null);
  }

  const counts: Record<NoteFilter, number> = { all: items.length, margin: notes.length, highlights: highlights.length };

  return (
    <div className="notesPanel">
      {undo && (
        <p className="undoBar" role="status">
          {undo.label}
          <button className="textButton" onClick={undo.run}>
            Undo
          </button>
        </p>
      )}
      {items.length === 0 ? (
        <div className="emptyPanel">
          <h2>No notes yet</h2>
          <p>Select text in the paper to highlight it or add a note. Click beside a page to write a margin note.</p>
        </div>
      ) : (
        <Fold id="notes" title="Your notes" count={items.length}>
          <label className="searchField notesSearch">
            <Search />
            <span className="visuallyHidden">Search notes</span>
            <input type="search" placeholder="Search notes" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div className="filterChips" role="group" aria-label="Show">
            {(["all", "margin", "highlights"] as const).map((value) => (
              <button key={value} className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {value === "all" ? "All" : value === "margin" ? "Margin notes" : "Highlights"}
                <span className="chipCount">{counts[value]}</span>
              </button>
            ))}
          </div>
          {shown.length === 0 && <p className="hint">No notes match.</p>}
          <ol className="noteCards">
            {shown.map((item) => {
              const isEditing = editing?.id === item.id;
              const original = item.kind === "highlight" ? item.h.note : item.n.text;
              return (
                <li key={item.id} className={`noteCard ${isEditing ? "editing" : ""}`}>
                  <div className="noteCardHead">
                    <span className="noteKind">{item.kind === "highlight" ? "Highlight" : "Margin note"}</span>
                    <span aria-hidden>·</span>
                    <button className="pageLink" onClick={() => onJump(item.page, item.kind === "highlight" ? item.h.quote : undefined)}>
                      p. {item.page}
                    </button>
                    <SharedMark kind={item.kind === "highlight" ? "highlight" : "margin_note"} noteId={item.id} />
                    {!isEditing && (
                      <span className="noteItemActions">
                        <ShareToggle compact kind={item.kind === "highlight" ? "highlight" : "margin_note"} noteId={item.id} />
                        <button
                          className="iconButton small"
                          aria-label={item.kind === "highlight" && !original ? "Add a note" : "Edit note"}
                          title={item.kind === "highlight" && !original ? "Add a note" : "Edit note"}
                          onClick={() => setEditing({ id: item.id, text: readDraft(draftKey(item)) ?? original })}
                        >
                          <Pencil />
                        </button>
                        <button
                          className="iconButton small"
                          aria-label={item.kind === "highlight" ? "Delete highlight" : "Delete note"}
                          title={item.kind === "highlight" ? "Delete highlight" : "Delete note"}
                          onClick={() => (item.kind === "highlight" ? onDeleteHighlight(item.h) : onDeleteNote(item.n))}
                        >
                          <Trash />
                        </button>
                      </span>
                    )}
                  </div>
                  {item.kind === "highlight" && <q className={`quote hl-text-${item.h.color}`}>{item.h.quote}</q>}
                  {isEditing ? (
                    <>
                      <NoteEditor
                        label={item.kind === "highlight" ? "Note on this highlight" : "Margin note"}
                        value={editing.text}
                        onChange={(text) => {
                          setEditing({ id: item.id, text });
                          keepDraft(draftKey(item), text, original);
                        }}
                        autoFocus
                        rows={4}
                        onSubmit={() => save(item)}
                        onCancel={() => cancel(item)}
                      />
                      <div className="tipActions">
                        <button className="button small primary" disabled={item.kind === "note" && !editing.text.trim()} onClick={() => save(item)}>
                          Save
                        </button>
                        <button className="button small" onClick={() => cancel(item)}>
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    original && (
                      <div className="noteText">
                        <Markdown text={original} />
                      </div>
                    )
                  )}
                </li>
              );
            })}
          </ol>
        </Fold>
      )}
      <Fold id="backlinks" title="Linked from other papers" count={backlinks.length}>
        {backlinks.length === 0 ? (
          <p className="hint">No other notes link here yet. Link to this paper from any note with [[its title]].</p>
        ) : (
          <ul className="backlinks">
            {backlinks.map((link, index) => (
              <li key={index}>
                <Link href={`/papers/${link.source_paper_id}`}>{link.source_paper_title}</Link>
                <span className="meta">
                  {link.kind === "summary" ? "summary" : link.kind === "highlight" ? "highlight note" : "margin note"}
                  {link.page_number ? `, p. ${link.page_number}` : ""}
                </span>
                <p>{link.excerpt}</p>
              </li>
            ))}
          </ul>
        )}
      </Fold>
    </div>
  );
}

const GUIDE_DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The Guide's sections. They open once it has just been written, which the reader asked to see. */
const GUIDE_FOLDS = ["guide-topic", "guide-concepts", "guide-papers", "guide-optional"];

/** What to know and read before this paper: worked out when the reader asks (one AI call) and saved. */
function GuidePanel({
  paper,
  level,
  onLevel,
  onJump,
}: {
  paper: Paper;
  level: Level;
  onLevel: (level: Level) => void;
  onJump: (page: number, quote?: string, pageEnd?: number | null) => void;
}) {
  const topicNow = useResearchTopic(paper);
  const explain = useConcept();
  const openFolds = useOpenFolds();
  const [found, setFound] = useState<Prerequisites | null>(null);
  const needed = found?.papers.filter((paper) => !paper.optional) ?? [];
  const optional = found?.papers.filter((paper) => paper.optional) ?? [];
  const [state, setState] = useState<"loading" | "none" | "working" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  // Written again, it stays as deep as it was.
  async function work(forLevel: Level, deeper = found !== null && !found.first_draft) {
    setState("working");
    setError(null);
    try {
      setFound(await client.findPrerequisites(paper.id, forLevel, deeper));
      openFolds(...GUIDE_FOLDS);
      setState("ready");
    } catch (caught) {
      setError((caught as Error).message);
      // What was written before is still there to read.
      setState(found ? "ready" : "error");
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    client
      .prerequisites(paper.id)
      .then(async (saved) => {
        let written = saved;
        if (!written && (await client.prep(paper.id)).writing.guide) {
          // Asked for before the reader left this page.
          setState("working");
          written = await client.awaitPrerequisites(paper.id);
          openFolds(...GUIDE_FOLDS);
        }
        setFound(written);
        setState(written ? "ready" : "none");
      })
      .catch((caught: Error) => {
        setError(caught.message);
        setState("error");
      });
    // Runs once per paper; a level change offers a redo instead of spending a call by itself.
     
  }, [paper.id, openFolds]);

  useOnReturn(() => {
    if (state !== "none" && state !== "ready") return;
    client.prerequisites(paper.id).then(
      (saved) => {
        if (!saved || saved.created_at === found?.created_at) return;
        setFound(saved);
        setState((now) => (now === "none" ? "ready" : now));
      },
      () => undefined,
    );
  });

  const mapHref = `/?view=maps&topic=${encodeURIComponent(paper.title)}`;

  return (
    <div className="guidePanel">
      <div className="guideHead">
        <h2>Before you read</h2>
        <LevelSelect level={level} onLevel={onLevel} />
      </div>
      {state === "loading" && <p className="hint">Loading…</p>}
      {state === "none" && (
        <div className="summaryStart">
          <p className="hint">
            The concepts to know before you start, and the papers to read first, for the level picked above. Written by AI in about
            20 seconds, then saved.
          </p>
          <TopicHint now={topicNow} />
          <button className="button small" onClick={() => void work(level)}>
            Create the Guide
          </button>
          <CreditHint credits={TYPICAL.guide} />
        </div>
      )}
      {state === "working" && (
        <WriteProgress
          paperId={paper.id}
          what="guide"
          steps={[
            { key: "reading", label: `Reading the text of ${pagesOf(paper)}`, seconds: 4 },
            { key: "writing", label: "Picking the concepts and papers to know first", seconds: 10 },
            { key: "checking", label: "Checking that each recommended paper exists", seconds: 3 },
          ]}
        />
      )}
      {state === "error" && (
        <div>
          <p className="error" role="alert">
            {error ?? "Something went wrong."}
          </p>
          <button className="button" onClick={() => void work(level)}>
            Try again
          </button>
        </div>
      )}
      {state === "ready" && found && (
        <>
          {error && <p className="error" role="alert">{error}</p>}
          {found.level !== level && (
            <p className="levelNote">
              Written at {levelLabel(found.level)} level.{" "}
              <button className="textButton" onClick={() => void work(level)}>
                Redo at {levelLabel(level)} level
              </button>
            </p>
          )}
          {found.first_draft && <GoDeeper what="Guide" onClick={() => void work(found.level, true)} />}
          <TopicChanged now={topicNow} written={found.topic} onAgain={() => void work(level)} />
          {found.overview && <TermText text={found.overview} terms={found.concepts} />}
          {found.topic && (
            <Fold id="guide-topic" title="Where to look for your topic" count={found.topic_points?.length}>
              <TopicLine topic={found.topic} now={topicNow} />
              {found.topic_points?.length ? (
                <ul className="summaryPoints">
                  {found.topic_points.map((place) => (
                    <li key={place.text}>
                      <TermText text={place.text} terms={found.concepts} />
                      <span className="pointRefs">
                        {place.citations.map((ref) => (
                          <button
                            key={ref.quote}
                            className="pageRef"
                            onClick={() => onJump(ref.page_number, ref.quote, ref.page_end)}
                            title="Go to this place"
                          >
                            {pageLabel(ref)}
                          </button>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint">{NOTHING_CITED.topic}</p>
              )}
            </Fold>
          )}
          <Fold id="guide-concepts" title="Key concepts" count={found.concepts.length}>
            {found.concepts.length ? (
              <dl className="glossary">
                {found.concepts.map((concept) => (
                  <div key={concept.term}>
                    <dt>
                      <span>
                        <MathText text={concept.term} />
                      </span>
                      <button
                        className="textButton"
                        aria-label={`Explain ${concept.term} step by step`}
                        onClick={(event) => explain(concept, event.currentTarget)}
                      >
                        Explain more
                      </button>
                    </dt>
                    <dd>
                      <TermMeaning idea={concept} terms={found.concepts.filter((other) => other !== concept)} />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="hint">Nothing beyond what this level already knows.</p>
            )}
            <LookUpForm />
          </Fold>
          <Fold id="guide-papers" title="Read these first" count={needed.length}>
            {found.papers.length === 0 && (
              <p className="hint">No earlier papers to recommend that could be found in arXiv, OpenAlex or Semantic Scholar.</p>
            )}
            {optional.length > 0 && needed.length === 0 && (
              <p className="hint">None. You can start this paper without reading another one first.</p>
            )}
            <SuggestedPapers
              papers={needed}
              notFound={optional.length ? [] : found.not_found}
              unchecked={optional.length ? [] : found.unchecked}
            />
          </Fold>
          {optional.length > 0 && (
            <Fold id="guide-optional" title="Optional background" count={optional.length}>
              <p className="hint">Helpful for the wider picture. You can follow this paper without them.</p>
              <SuggestedPapers papers={optional} notFound={found.not_found} unchecked={found.unchecked} ordered={false} />
            </Fold>
          )}
          <p className="refreshLine">
            {found.by_assistant ? "Written by your own assistant" : "AI-written"} from this paper on {GUIDE_DATE.format(new Date(found.created_at))}.{" "}
            <button className="textButton" onClick={() => void work(level)}>
              Write it again
            </button>
          </p>
        </>
      )}
      <Link className="mapPromo" href={mapHref}>
        <RouteIcon />
        <span>
          <strong>Reading map</strong>
          <span>Papers on this topic in reading order, from a real literature search.</span>
        </span>
        <ArrowRight />
      </Link>
    </div>
  );
}
