"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
  client,
  LEVELS,
  memoryUrl,
  type Backlink,
  type ChatMessage,
  type Citation,
  type Highlight,
  type Level,
  type MarginNote,
  type Paper,
  type Prep,
  type Prerequisites,
} from "@/lib/api";

import { Download, Grip, Pencil, Trash } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { NoteEditor } from "./note-editor";
import { SuggestedPapers } from "./paper-suggestions";

export type Tab = "prereqs" | "chat" | "summary" | "notes";
export const DEFAULT_TABS: Tab[] = ["prereqs", "chat", "summary", "notes"];
export type Dock = "left" | "right";

/** A request that has no answer yet: shown at the end of the chat until it arrives. */
export interface PendingTurn {
  kind: "chat" | "explain";
  text: string;
  label?: string;
  page?: number;
  image?: string;
  /** The passage a question was asked about. */
  focus?: string;
}

export interface QueuedTurn extends PendingTurn {
  id: string;
}

export interface ChatState {
  messages: ChatMessage[];
  /** Requests without an answer yet, in order. The first is being answered; the rest wait. */
  queue: QueuedTurn[];
  error: string | null;
  /** Snipped images by message id, kept for this visit only (they are not stored). */
  images: Record<string, string>;
}

interface SidePanelProps {
  tab: Tab;
  onTab: (tab: Tab) => void;
  paper: Paper;
  level: Level;
  chat: ChatState;
  /** A passage from the paper attached to the next Explain or question. */
  attached: string | null;
  onClearAttached: () => void;
  onAsk: (question: string) => void;
  onCancelQueued: (id: string) => void;
  /** How far IntuitRead has read the paper ahead of questions. */
  prep: Prep | null;
  onExplainAttached: () => void;
  onClearChat: () => void;
  onJump: (page: number) => void;
  onSummary: (summary: string) => void;
  highlights: Highlight[];
  notes: MarginNote[];
  backlinks: Backlink[];
  tabOrder: Tab[];
  onTabOrder: (order: Tab[]) => void;
  dock: Dock;
  onDock: (dock: Dock) => void;
  width: number;
  onWidth: (width: number) => void;
  onDeleteHighlight: (highlight: Highlight) => void;
  onDeleteNote: (note: MarginNote) => void;
  onUpdateHighlightNote: (highlight: Highlight, note: string) => void;
  onUpdateNote: (note: MarginNote, text: string) => void;
  /** Set right after a delete, so it can be undone. */
  undo: { label: string; run: () => void } | null;
}

const LABELS: Record<Tab, string> = { prereqs: "Before you read", chat: "Chat", summary: "Summary", notes: "Notes" };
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

export function SidePanel(props: SidePanelProps) {
  const [dragTab, setDragTab] = useState<Tab | null>(null);
  const [moving, setMoving] = useState<{ x: number; top: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const dragged = useRef(false);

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

  function dropOn(target: Tab) {
    if (!dragTab || dragTab === target) return;
    const order = props.tabOrder.filter((t) => t !== dragTab);
    order.splice(order.indexOf(target) + (props.tabOrder.indexOf(dragTab) < props.tabOrder.indexOf(target) ? 1 : 0), 0, dragTab);
    props.onTabOrder(order);
  }

  const side = moving ? (moving.x < window.innerWidth / 2 ? "left" : "right") : null;
  return (
    <aside
      ref={panel}
      className={`sidePanel dock-${props.dock}`}
      style={{ "--panel-width": `${props.width}px` } as React.CSSProperties}
      aria-label="Reading companion"
    >
      {side && (
        <div
          className={`dockPreview ${side}`}
          style={{ top: moving!.top }}
          aria-hidden
        />
      )}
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
      <div className="tabs">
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
        <div className="tabList" role="tablist">
          {props.tabOrder.map((id) => (
            <button
              key={id}
              role="tab"
              id={`tab-${id}`}
              aria-selected={props.tab === id}
              aria-controls={`panel-${id}`}
              className={`${props.tab === id ? "active" : ""} ${dragTab === id ? "dragging" : ""}`}
              onClick={() => props.onTab(id)}
              draggable
              title="Drag to reorder"
              onDragStart={(event) => {
                setDragTab(id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(event) => {
                if (dragTab) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                dropOn(id);
              }}
              onDragEnd={() => setDragTab(null)}
            >
              {LABELS[id]}
            </button>
          ))}
        </div>
      </div>
      <div className="panelBody" role="tabpanel" id={`panel-${props.tab}`} aria-labelledby={`tab-${props.tab}`}>
        {props.tab === "prereqs" && (
          <PrereqPanel
            paperId={props.paper.id}
            level={props.level}
            onExplain={(concept) => {
              props.onTab("chat");
              props.onAsk(
                `Before I read this paper: explain "${concept}" and how this paper relies on it.`,
              );
            }}
          />
        )}
        {props.tab === "chat" && <ChatPanel {...props} />}
        {props.tab === "summary" && <SummaryPanel {...props} />}
        {props.tab === "notes" && <NotesPanel {...props} />}
      </div>
    </aside>
  );
}

function Citations({ citations, onJump }: { citations: Citation[]; onJump: (page: number) => void }) {
  if (!citations.length) return null;
  return (
    <ul className="citations" aria-label="Sources in the paper">
      {citations.map((citation, index) => (
        <li key={index}>
          <button onClick={() => onJump(citation.page_number)} title="Go to this page">
            <q>{citation.quote}</q>
            <span className="pageRef">p. {citation.page_number}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const levelLabel = (level?: Level) => LEVELS.find((l) => l.value === level)?.label;

function ExplainRequestCard({
  label,
  page,
  source,
  image,
  onJump,
}: {
  label: string;
  page?: number | null;
  source?: string;
  image?: string;
  onJump: (page: number) => void;
}) {
  return (
    <div className="explainRequest">
      <p className="label">
        Explain: {label}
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
    </div>
  );
}

function ChatPanel({
  paper,
  level,
  chat,
  attached,
  onClearAttached,
  onAsk,
  onCancelQueued,
  onExplainAttached,
  onClearChat,
  onJump,
  prep,
}: SidePanelProps) {
  const [question, setQuestion] = useState("");
  const [showMemory, setShowMemory] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const { messages, queue, error, images } = chat;
  const busy = queue.length > 0;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, queue.length]);

  function send() {
    const text = question.trim();
    if (!text) return;
    setQuestion("");
    onAsk(text);
  }

  if (showMemory) return <MemoryView paper={paper} onBack={() => setShowMemory(false)} />;

  return (
    <div className="chatPanel">
      <div className="chatHead">
        <span className="hint">Explanations and questions share this chat. Level: {levelLabel(level)}.</span>
        <button className="textButton" onClick={() => setShowMemory(true)} title="What the assistant remembers about this paper">
          Memory
        </button>
      </div>
      <PrepLine prep={prep} />
      <div className="messages">
        {messages.length === 0 && !busy && (
          <div className="emptyPanel">
            <h2>Ask or explain</h2>
            <p>
              Select text in the paper and choose Explain, or use Snip (S) and drag a box or click an equation or
              figure. Ask anything about the method, a result or a term below.
            </p>
            <p className="hint">Answers are written for the level in the toolbar and quote the sentences they rely on.</p>
          </div>
        )}
        {messages.map((message) => (
          <div key={message.id} className={`message ${message.role} ${message.kind}`}>
            {message.role === "user" && message.kind === "explain" ? (
              <ExplainRequestCard
                label={message.extra.label ?? "Passage"}
                page={message.extra.page_number}
                source={message.extra.source}
                image={images[message.id]}
                onJump={onJump}
              />
            ) : message.role === "assistant" ? (
              <>
                <Markdown text={message.content} />
                <Citations citations={message.citations} onJump={onJump} />
                {!!message.extra.unverified_quotes && (
                  <p className="hint">
                    {message.extra.unverified_quotes} quote{message.extra.unverified_quotes > 1 ? "s" : ""} the AI
                    gave could not be found word for word in the paper and{" "}
                    {message.extra.unverified_quotes > 1 ? "were" : "was"} removed.
                  </p>
                )}
              </>
            ) : (
              <p>{message.content}</p>
            )}
          </div>
        ))}
        {queue.map((turn, index) => (
          <div key={turn.id} className={`message user ${turn.kind} queued ${index === 0 ? "active" : "waiting"}`}>
            {turn.kind === "explain" ? (
              <ExplainRequestCard
                label={turn.label ?? "Passage"}
                page={turn.page}
                source={turn.text}
                image={turn.image}
                onJump={onJump}
              />
            ) : (
              <>
                {turn.focus && <blockquote className="sourceText">{turn.focus}</blockquote>}
                <p>{turn.text}</p>
              </>
            )}
            <p className="turnStatus" role="status">
              {index === 0 ? (
                <>
                  <span className="spinner" aria-hidden />
                  {turn.kind === "explain" ? "Explaining…" : "Answering…"}
                </>
              ) : (
                <>
                  <span className="queueBadge">{ordinal(index)} in line</span>
                  Waits for the answer above
                  <button type="button" className="textButton" onClick={() => onCancelQueued(turn.id)}>
                    Cancel
                  </button>
                </>
              )}
            </p>
          </div>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
        <div ref={end} />
      </div>
      <form
        className="askForm"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {busy && (
          <p className="queueBar" role="status">
            <span className="spinner" aria-hidden />
            {queue.length === 1
              ? "Working on 1 request. You can keep asking; new ones wait their turn."
              : `Working on 1 request, ${queue.length - 1} waiting. They run in order.`}
          </p>
        )}
        {attached && (
          <p className="focusChip">
            About: <q>{attached.length > 140 ? `${attached.slice(0, 140)}…` : attached}</q>
            <button type="button" className="textButton" onClick={onClearAttached} aria-label="Remove this passage">
              ×
            </button>
          </p>
        )}
        <textarea
          aria-label="Ask about this paper"
          rows={3}
          value={question}
          placeholder={attached ? "Ask about this passage, or press Explain…" : "Ask about this paper…"}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        <div className="panelActions">
          <button
            type="button"
            className={`button ${attached && !question.trim() ? "primary" : ""}`}
            disabled={!attached}
            onClick={onExplainAttached}
            title={attached ? "Explain the attached passage" : "Select text in the paper first, then choose Explain"}
          >
            Explain
          </button>
          <button
            className={`button ${!attached || question.trim() ? "primary" : ""}`}
            type="submit"
            disabled={!question.trim()}
            title={busy ? "Adds your question to the queue; it is answered after the ones before it" : undefined}
          >
            {busy ? "Ask next" : "Ask"}
          </button>
          {messages.length > 0 && (
            <span className="pushRight">
              <ConfirmButton
                label="Clear chat"
                question="Clear this conversation?"
                confirmLabel="Clear"
                onConfirm={onClearChat}
              />
            </span>
          )}
        </div>
      </form>
    </div>
  );
}

/** The paper's memory file: the reader's notes for the assistant plus the whole conversation. */
function ordinal(index: number): string {
  if (index === 1) return "Next";
  const suffix = index === 2 ? "nd" : index === 3 ? "rd" : "th";
  return `${index}${suffix}`;
}

/** One line under the chat header on how far the background read of the paper has got. */
function PrepLine({ prep }: { prep: Prep | null }) {
  if (!prep || prep.state === "off" || prep.state === "idle") return null;
  if (prep.state === "ready") {
    return <p className="prepLine ready">Paper read ahead of time. Answers draw on those notes.</p>;
  }
  if (prep.state === "failed") {
    return (
      <p className="prepLine failed">
        Couldn&apos;t read the paper ahead of time ({prep.error}). Answers still work, but take longer. Retrying
        shortly.
      </p>
    );
  }
  const step =
    prep.stage === "deep"
      ? "Quick map done; now working through equations and figures"
      : "Reading the whole paper so answers come fast";
  return (
    <p className="prepLine reading" role="status">
      <span className="spinner" aria-hidden />
      {step} ({Math.min(prep.stages_done + 1, prep.stages_total)} of {prep.stages_total})…
    </p>
  );
}

function MemoryView({ paper, onBack }: { paper: Paper; onBack: () => void }) {
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [readingNotes, setReadingNotes] = useState("");
  const [notes, setNotes] = useState("");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client.memory(paper.id).then(
      (memory) => {
        setMarkdown(memory.markdown);
        setReadingNotes(memory.reading_notes);
        setNotes(memory.notes);
        setSaved(memory.notes);
      },
      (caught: Error) => setError(caught.message),
    );
  }, [paper.id]);

  function save() {
    client.updateMemory(paper.id, notes).then(
      (memory) => {
        setMarkdown(memory.markdown);
        setSaved(memory.notes);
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
        explanations and the chat remember each other. Add notes for it below: your background, why you are reading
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
        <button className="button primary" disabled={notes === saved} onClick={save}>
          Save notes
        </button>
        {notes !== saved && <span className="hint">Unsaved</span>}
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

function SummaryPanel({ paper, level, onSummary, onJump }: SidePanelProps) {
  const [text, setText] = useState(paper.summary);
  const [editing, setEditing] = useState(!paper.summary);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [citations, setCitations] = useState<Citation[]>([]);
  const saved = useRef(paper.summary);

  useEffect(() => {
    if (text === saved.current) return;
    const timer = setTimeout(() => {
      saved.current = text;
      onSummary(text);
    }, 800);
    return () => clearTimeout(timer);
  }, [text, onSummary]);

  return (
    <div className="summaryPanel">
      <div className="panelActions">
        <button className="button" onClick={() => setEditing(!editing)}>
          {editing ? "Preview" : "Edit"}
        </button>
        <button
          className="button"
          disabled={drafting}
          onClick={async () => {
            setDrafting(true);
            setError(null);
            try {
              const result = await client.explain(paper.id, { target: "paper", level });
              const draft = `${text.trim() ? `${text.trim()}\n\n---\n\n` : ""}${result.explanation}`;
              setText(draft);
              setCitations(result.citations);
              setEditing(true);
            } catch (caught) {
              setError((caught as Error).message);
            } finally {
              setDrafting(false);
            }
          }}
        >
          {drafting ? "Drafting…" : "Draft with AI"}
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {editing ? (
        <NoteEditor
          label="Paper summary"
          value={text}
          onChange={setText}
          rows={18}
          placeholder="Summarize the paper in your own words. Markdown and [[links]] to other papers work here."
        />
      ) : text.trim() ? (
        <Markdown text={text} />
      ) : (
        <p className="hint">No summary yet.</p>
      )}
      {citations.length > 0 && (
        <>
          <p className="label">The AI draft drew on</p>
          <Citations citations={citations} onJump={onJump} />
        </>
      )}
      <p className="hint">Saved automatically.</p>
    </div>
  );
}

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
  const items = [
    ...highlights.map((h) => ({ kind: "highlight" as const, id: h.id, page: h.page_number, y: h.rects[0]?.y ?? 0, h })),
    ...notes.map((n) => ({ kind: "note" as const, id: n.id, page: n.page_number, y: n.y, n })),
  ].sort((a, b) => a.page - b.page || a.y - b.y);

  function save(item: (typeof items)[number]) {
    if (!editing) return;
    if (item.kind === "highlight") onUpdateHighlightNote(item.h, editing.text);
    else if (editing.text.trim()) onUpdateNote(item.n, editing.text);
    setEditing(null);
  }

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
      {items.length === 0 && <p className="hint">Your highlights and margin notes will appear here.</p>}
      <ol className="noteList">
        {items.map((item) => {
          const isEditing = editing?.id === item.id;
          const original = item.kind === "highlight" ? item.h.note : item.n.text;
          return (
            <li key={item.id} className={isEditing ? "editing" : ""}>
              <button className="pageRef" onClick={() => onJump(item.page)}>
                p. {item.page}
              </button>
              <div className="noteItemBody">
                {item.kind === "highlight" && <q className={`quote hl-text-${item.h.color}`}>{item.h.quote}</q>}
                {isEditing ? (
                  <>
                    <NoteEditor
                      label={item.kind === "highlight" ? "Note on this highlight" : "Margin note"}
                      value={editing.text}
                      onChange={(text) => setEditing({ id: item.id, text })}
                      autoFocus
                      rows={4}
                      onSubmit={() => save(item)}
                      onCancel={() => setEditing(null)}
                    />
                    <div className="tipActions">
                      <button
                        className="button small primary"
                        disabled={item.kind === "note" && !editing.text.trim()}
                        onClick={() => save(item)}
                      >
                        Save
                      </button>
                      <button className="button small" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  original && <Markdown text={original} />
                )}
              </div>
              {!isEditing && (
                <span className="noteItemActions">
                  <button
                    className="iconButton small"
                    aria-label={item.kind === "highlight" ? (original ? "Edit note" : "Add a note") : "Edit note"}
                    title={item.kind === "highlight" ? (original ? "Edit note" : "Add a note") : "Edit note"}
                    onClick={() => setEditing({ id: item.id, text: original })}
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
            </li>
          );
        })}
      </ol>
      <p className="label">Linked from</p>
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
    </div>
  );
}

/** What to know and read before this paper: worked out once per paper (one AI call) and saved. */
function PrereqPanel({
  paperId,
  level,
  onExplain,
}: {
  paperId: string;
  level: Level;
  onExplain: (concept: string) => void;
}) {
  const [found, setFound] = useState<Prerequisites | null>(null);
  const [state, setState] = useState<"loading" | "working" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  async function work(forLevel: Level) {
    setState("working");
    setError(null);
    try {
      setFound(await client.findPrerequisites(paperId, forLevel));
      setState("ready");
    } catch (caught) {
      setError((caught as Error).message);
      setState("error");
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    client
      .prerequisites(paperId)
      .then((saved) => {
        if (saved) {
          setFound(saved);
          setState("ready");
        } else {
          // Nothing saved yet: work it out now, so the tab is useful the first time it opens.
          void work(level);
        }
      })
      .catch((caught: Error) => {
        setError(caught.message);
        setState("error");
      });
    // Runs once per paper; a level change offers a redo instead of spending a call by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperId]);

  if (state === "loading") return <p className="hint">Loading…</p>;
  if (state === "working")
    return (
      <div className="prereqPanel">
        <p className="turnStatus" role="status">
          <span className="spinner" aria-hidden />
          Working out what to know first, then checking each recommended paper exists…
        </p>
      </div>
    );
  if (state === "error" || !found)
    return (
      <div className="prereqPanel">
        <p className="error" role="alert">
          {error ?? "Something went wrong."}
        </p>
        <button className="button" onClick={() => void work(level)}>
          Try again
        </button>
      </div>
    );

  return (
    <div className="prereqPanel">
      <div className="chatHead">
        <span className="hint">Written for: {levelLabel(found.level)}.</span>
        <button
          className="textButton"
          onClick={() => void work(level)}
          title={found.level === level ? "Work it out again" : `Redo for ${levelLabel(level)}, the level in the toolbar`}
        >
          {found.level === level ? "Refresh" : `Redo for ${levelLabel(level)}`}
        </button>
      </div>
      <Markdown text={found.overview} />
      <h2 className="panelHeading">Concepts to know first</h2>
      {found.concepts.length ? (
        <ul className="conceptList">
          {found.concepts.map((concept) => (
            <li key={concept.term}>
              <div>
                <strong>{concept.term}</strong>
                <Markdown text={concept.meaning} />
              </div>
              <button
                className="button small"
                onClick={() => onExplain(concept.term)}
                title="Ask the chat to explain this concept"
              >
                Explain
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">Nothing beyond what this level already knows.</p>
      )}
      <h2 className="panelHeading">Read these first</h2>
      {found.papers.length === 0 && (
        <p className="hint">No earlier papers to recommend that could be found in arXiv, OpenAlex or Semantic Scholar.</p>
      )}
      <SuggestedPapers papers={found.papers} notFound={found.not_found} unchecked={found.unchecked} />
    </div>
  );
}
