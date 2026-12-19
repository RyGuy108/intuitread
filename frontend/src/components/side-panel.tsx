"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
  client,
  type Backlink,
  type ChatMessage,
  type Citation,
  type Explanation,
  type Highlight,
  type Level,
  type MarginNote,
  type Paper,
} from "@/lib/api";

import { Grip, Trash } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { NoteEditor } from "./note-editor";

export type Tab = "explain" | "chat" | "summary" | "notes";
export const DEFAULT_TABS: Tab[] = ["explain", "chat", "summary", "notes"];
export type Dock = "left" | "right";

export interface ExplainState {
  label: string;
  source?: string;
  image?: string;
  page?: number;
  y?: number;
  loading: boolean;
  result?: Explanation;
  error?: string;
}

interface SidePanelProps {
  tab: Tab;
  onTab: (tab: Tab) => void;
  paper: Paper;
  level: Level;
  explain: ExplainState | null;
  onSaveExplanation: (state: ExplainState) => void;
  onFollowUp: (focus: string) => void;
  chatFocus: string | null;
  onClearFocus: () => void;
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
  /** Set right after a delete, so it can be undone. */
  undo: { label: string; run: () => void } | null;
}

const LABELS: Record<Tab, string> = { explain: "Explain", chat: "Chat", summary: "Summary", notes: "Notes" };
export const MIN_PANEL = 300;
export const MAX_PANEL = 640;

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

  // Drag the inner edge to resize.
  function startResize(event: React.PointerEvent) {
    event.preventDefault();
    const box = panel.current!.getBoundingClientRect();
    const onMove = (move: PointerEvent) => {
      const width = props.dock === "right" ? box.right - move.clientX : move.clientX - box.left;
      props.onWidth(Math.round(Math.min(MAX_PANEL, Math.max(MIN_PANEL, width))));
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
          if (event.key === grow) props.onWidth(Math.min(MAX_PANEL, props.width + 20));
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
        {props.tab === "explain" && <ExplainPanel {...props} />}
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

function ExplainPanel({ explain, onJump, onSaveExplanation, onFollowUp }: SidePanelProps) {
  if (!explain) {
    return (
      <div className="emptyPanel">
        <h2>Nothing explained yet</h2>
        <p>
          Select text and choose Explain, or switch to Paragraph (P) and click a paragraph. For an equation,
          figure or table, switch to Snip (S) and drag a box around it.
        </p>
        <p className="hint">
          Explanations are written for the level set in the toolbar and quote the sentences they rely on.
        </p>
      </div>
    );
  }
  return (
    <div className="explainPanel">
      <p className="label">{explain.label}{explain.page ? `, page ${explain.page}` : ""}</p>
      {explain.image && (
        // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
        <img className="snipPreview" src={explain.image} alt="The region you snipped" />
      )}
      {explain.source && !explain.image && <blockquote className="sourceText">{explain.source}</blockquote>}
      {explain.loading && <p className="status" role="status">Reading the paper…</p>}
      {explain.error && <p className="error" role="alert">{explain.error}</p>}
      {explain.result && (
        <>
          <Markdown text={explain.result.explanation} />
          {explain.result.key_terms.length > 0 && (
            <dl className="keyTerms">
              {explain.result.key_terms.map((term) => (
                <div key={term.term}>
                  <dt>{term.term}</dt>
                  <dd>
                    <Markdown text={term.meaning} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <p className="label">From the paper</p>
          <Citations citations={explain.result.citations} onJump={onJump} />
          {explain.result.citations.length === 0 && (
            <p className="hint">No supporting sentence could be matched in the paper, so treat this as background.</p>
          )}
          {explain.result.unverified_quotes > 0 && (
            <p className="hint">
              {explain.result.unverified_quotes} quote{explain.result.unverified_quotes > 1 ? "s" : ""} the AI gave
              could not be found word for word in the paper and {explain.result.unverified_quotes > 1 ? "were" : "was"}{" "}
              removed.
            </p>
          )}
          <div className="panelActions">
            {explain.page && (
              <button className="button" onClick={() => onSaveExplanation(explain)}>
                Save to margin
              </button>
            )}
            <button className="button" onClick={() => onFollowUp(explain.source ?? explain.label)}>
              Ask a follow-up
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ChatPanel({ paper, level, chatFocus, onClearFocus, onJump }: SidePanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    client.chat(paper.id).then(setMessages, (caught: Error) => setError(caught.message));
  }, [paper.id]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, pending]);

  async function send() {
    const text = question.trim();
    if (!text || pending) return;
    setPending(text);
    setQuestion("");
    setError(null);
    try {
      const added = await client.ask(paper.id, { question: text, level, focus_text: chatFocus ?? undefined });
      setMessages((current) => [...current, ...added]);
      onClearFocus();
    } catch (caught) {
      setError((caught as Error).message);
      setQuestion(text);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="chatPanel">
      <div className="messages">
        {messages.length === 0 && !pending && (
          <p className="hint">Ask about the method, a result or a term. Answers quote the paper.</p>
        )}
        {messages.map((message) => (
          <div key={message.id} className={`message ${message.role}`}>
            {message.role === "assistant" ? <Markdown text={message.content} /> : <p>{message.content}</p>}
            {message.role === "assistant" && <Citations citations={message.citations} onJump={onJump} />}
          </div>
        ))}
        {pending && (
          <>
            <div className="message user">
              <p>{pending}</p>
            </div>
            <p className="status" role="status">Thinking…</p>
          </>
        )}
        <div ref={end} />
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <form
        className="askForm"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {chatFocus && (
          <p className="focusChip">
            About: <q>{chatFocus.length > 140 ? `${chatFocus.slice(0, 140)}…` : chatFocus}</q>
            <button type="button" className="textButton" onClick={onClearFocus} aria-label="Stop asking about this passage">
              ×
            </button>
          </p>
        )}
        <textarea
          aria-label="Ask about this paper"
          rows={3}
          value={question}
          placeholder="Ask about this paper…"
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="panelActions">
          <button className="button primary" type="submit" disabled={!question.trim() || !!pending}>
            Ask
          </button>
          {messages.length > 0 && (
            <ConfirmButton
              label="Clear chat"
              question="Clear this conversation?"
              confirmLabel="Clear"
              onConfirm={() => void client.clearChat(paper.id).then(() => setMessages([]))}
            />
          )}
        </div>
      </form>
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

function NotesPanel({ highlights, notes, backlinks, onJump, onDeleteHighlight, onDeleteNote, undo }: SidePanelProps) {
  const items = [
    ...highlights.map((h) => ({ kind: "highlight" as const, page: h.page_number, y: h.rects[0]?.y ?? 0, h })),
    ...notes.map((n) => ({ kind: "note" as const, page: n.page_number, y: n.y, n })),
  ].sort((a, b) => a.page - b.page || a.y - b.y);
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
        {items.map((item) => (
          <li key={item.kind === "highlight" ? item.h.id : item.n.id}>
            <button className="pageRef" onClick={() => onJump(item.page)}>
              p. {item.page}
            </button>
            {item.kind === "highlight" ? (
              <div>
                <q className={`quote hl-text-${item.h.color}`}>{item.h.quote}</q>
                {item.h.note && <Markdown text={item.h.note} />}
              </div>
            ) : (
              <Markdown text={item.n.text} />
            )}
            <button
              className="iconButton small deleteNote"
              aria-label={item.kind === "highlight" ? "Delete highlight" : "Delete note"}
              title={item.kind === "highlight" ? "Delete highlight" : "Delete note"}
              onClick={() => (item.kind === "highlight" ? onDeleteHighlight(item.h) : onDeleteNote(item.n))}
            >
              <Trash />
            </button>
          </li>
        ))}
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
