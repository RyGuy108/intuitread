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

import { Markdown } from "./markdown";
import { NoteEditor } from "./note-editor";

export type Tab = "explain" | "chat" | "summary" | "notes";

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
}

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "explain", label: "Explain" },
  { id: "chat", label: "Chat" },
  { id: "summary", label: "Summary" },
  { id: "notes", label: "Notes" },
];

export function SidePanel(props: SidePanelProps) {
  return (
    <aside className="sidePanel" aria-label="Reading companion">
      <div className="tabs" role="tablist">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={props.tab === tab.id}
            aria-controls={`panel-${tab.id}`}
            className={props.tab === tab.id ? "active" : ""}
            onClick={() => props.onTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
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
        <h2>Ask about anything on the page</h2>
        <ol className="howTo">
          <li>
            <span className="howKey">Select</span>
            <span>Select text, then choose Explain. Nothing is highlighted unless you ask.</span>
          </li>
          <li>
            <span className="howKey">Paragraph</span>
            <span>Press P and click a paragraph to explain all of it.</span>
          </li>
          <li>
            <span className="howKey">Snip</span>
            <span>Press S and drag over an equation, figure or table.</span>
          </li>
        </ol>
        <p className="hint">Every explanation lists the sentences in the paper it rests on.</p>
      </div>
    );
  }
  return (
    <div className="explainPanel">
      <p className="label">
        {explain.label}
        {explain.page ? <span className="pageTag">Page {explain.page}</span> : null}
      </p>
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
          <p className="label">Where the paper says this</p>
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
              <button className="secondaryButton" onClick={() => onSaveExplanation(explain)}>
                Save to margin
              </button>
            )}
            <button className="secondaryButton" onClick={() => onFollowUp(explain.source ?? explain.label)}>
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
          <p className="hint">Ask anything about this paper: its method, a result, how it compares, what a term means.</p>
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
          <button className="primaryButton" type="submit" disabled={!question.trim() || !!pending}>
            Ask
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              className="textButton"
              onClick={() => {
                if (window.confirm("Clear this conversation?")) {
                  void client.clearChat(paper.id).then(() => setMessages([]));
                }
              }}
            >
              Clear chat
            </button>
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
        <button className="secondaryButton" onClick={() => setEditing(!editing)}>
          {editing ? "Preview" : "Edit"}
        </button>
        <button
          className="secondaryButton"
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
          placeholder="Your high-level summary of the paper. Markdown and [[links]] to other papers work here."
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

function NotesPanel({ highlights, notes, backlinks, onJump }: SidePanelProps) {
  const items = [
    ...highlights.map((h) => ({ kind: "highlight" as const, page: h.page_number, y: h.rects[0]?.y ?? 0, h })),
    ...notes.map((n) => ({ kind: "note" as const, page: n.page_number, y: n.y, n })),
  ].sort((a, b) => a.page - b.page || a.y - b.y);
  return (
    <div className="notesPanel">
      {items.length === 0 && <p className="hint">Highlights and margin notes you make will be listed here.</p>}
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
