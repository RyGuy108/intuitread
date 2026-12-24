"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { storedLevel } from "@/lib/ahead";
import { client, type ListMessage, type ListPath } from "@/lib/api";
import { shortAuthors } from "@/lib/format";
import { showable } from "@/lib/live-answer";
import { ArrowRight, Close, Sparkle } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { SOURCE, SuggestedPapers } from "./paper-suggestions";

export interface ChatPaper {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
}

/** Windows this narrow show the chat over the page and not beside it (see .listChat). */
export const CHAT_COVERS = "(max-width: 960px)";

/** The button in a page's header that opens and closes the chat beside it. */
export function AskButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button className={`button ${open ? "selected" : ""}`} aria-expanded={open} aria-controls="list-chat" onClick={onToggle}>
      <Sparkle /> Ask AI
    </button>
  );
}

/**
 * The page with its chat beside it. The chat is made the first time it is opened and then only
 * hidden, so a half-typed question or an answer being written survives closing it.
 */
export function WithListChat({ open, chat, children }: { open: boolean; chat: React.ReactNode; children: React.ReactNode }) {
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  return (
    <div className={`withChat ${open ? "chatOpen" : ""}`}>
      {children}
      {used && (
        <aside id="list-chat" className="listChat" aria-label="Ask about these papers" hidden={!open}>
          {chat}
        </aside>
      )}
    </div>
  );
}

/** Questions about the papers in one literature review or reading map. */
export function ListChat({
  path,
  open,
  papers,
  intro,
  sees,
  starters,
  folderId = null,
  onShowPaper,
  onAdded,
  onClose,
}: {
  path: ListPath;
  open: boolean;
  papers: ChatPaper[];
  intro: string;
  /** What of the papers the AI is given, said under the question box. */
  sees: string;
  starters: string[];
  /** Where papers it suggests are added. */
  folderId?: string | null;
  onShowPaper: (id: string) => void;
  onAdded: () => void;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<ListMessage[] | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState<{ question: string; text: string; searches: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Follow the answer as it grows, unless the reader has scrolled up.
  const following = useRef(true);

  useEffect(() => {
    let gone = false;
    client.listChat(path).then(
      (saved) => !gone && setMessages(saved),
      (caught: Error) => {
        if (gone) return;
        setMessages([]);
        setError(caught.message);
      },
    );
    return () => {
      gone = true;
    };
  }, [path]);

  useEffect(() => {
    if (open) box.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    const area = scroller.current;
    if (area && following.current) area.scrollTop = area.scrollHeight;
  }, [messages, asking, open]);

  async function ask(text: string) {
    if (!text.trim() || asking || !messages) return;
    following.current = true;
    setError(null);
    setQuestion("");
    setAsking({ question: text.trim(), text: "", searches: [] });
    try {
      const added = await client.askList(
        path,
        text.trim(),
        storedLevel(),
        (soFar) => setAsking((now) => now && { ...now, text: soFar }),
        (searches) => setAsking((now) => now && { ...now, searches }),
      );
      setMessages((now) => [...(now ?? []), ...added]);
    } catch (caught) {
      setError((caught as Error).message);
      setQuestion((typed) => typed || text); // to send again without retyping
    } finally {
      setAsking(null);
    }
  }

  const paperLink = useCallback(
    (id: string, title: React.ReactNode) => {
      const paper = papers.find((p) => p.id === id);
      // One that has since left the list is still named, but there is nothing to go to.
      if (!paper) return <cite>{title}</cite>;
      return (
        <button type="button" className="paperRef" title={paper.title} onClick={() => onShowPaper(id)}>
          {shortAuthors(paper.authors)}
          {paper.year ? ` (${paper.year})` : ""}
        </button>
      );
    },
    [papers, onShowPaper],
  );

  const empty = messages?.length === 0 && !asking;
  const live = asking ? showable(asking.text) : "";

  return (
    <>
      <header className="listChatHead">
        <h2>Ask AI</h2>
        <span className="headerSpacer" />
        {!!messages?.length && !asking && (
          <ConfirmButton
            label="Clear"
            question="Clear this conversation?"
            confirmLabel="Clear"
            onConfirm={() => void client.clearListChat(path).then(() => setMessages([]), (caught: Error) => setError(caught.message))}
          />
        )}
        <button className="iconButton" onClick={onClose} aria-label="Close the chat" title="Close">
          <Close />
        </button>
      </header>
      <div
        ref={scroller}
        className="listChatBody"
        onScroll={(event) => {
          const area = event.currentTarget;
          following.current = area.scrollHeight - area.scrollTop - area.clientHeight < 40;
        }}
      >
        {messages === null && <p className="hint">Loading…</p>}
        {empty && (
          <>
            <p className="listChatIntro">{intro}</p>
            <ul className="starters" aria-label="Questions to start with">
              {starters.map((starter) => (
                <li key={starter}>
                  <button type="button" onClick={() => void ask(starter)}>
                    {starter}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <div aria-live="polite">
          {messages?.map((message) =>
            message.role === "user" ? (
              <div key={message.id} className="message user">
                <p>{message.content}</p>
              </div>
            ) : (
              <div key={message.id} className="message assistant">
                <Markdown text={message.content} renderPaper={paperLink} />
                {message.quotes.length > 0 && (
                  <ul className="listQuotes" aria-label="Word for word from the papers">
                    {message.quotes.map(({ quote, paper_id }) => (
                      <li key={quote}>
                        <q>
                          <MathText text={quote} />
                        </q>
                        {paperLink(paper_id, "A paper no longer listed")}
                      </li>
                    ))}
                  </ul>
                )}
                {(message.papers.length > 0 || !!message.extra.not_found?.length || !!message.extra.unchecked?.length) && (
                  <section aria-label="Papers not in this list">
                    <h3>Not in this list</h3>
                    <SuggestedPapers
                      papers={message.papers}
                      notFound={message.extra.not_found}
                      unchecked={message.extra.unchecked}
                      folderId={folderId}
                      onAdded={onAdded}
                      ordered={false}
                    />
                  </section>
                )}
                {!!message.extra.searched?.length && (
                  <p className="hint listSearched">
                    Searched for {message.extra.searched.join("; ")}.
                    {!!message.extra.search_failed?.length &&
                      ` No answer from ${message.extra.search_failed.map((name) => SOURCE[name] ?? name).join(", ")}, so papers may be missing.`}
                  </p>
                )}
              </div>
            ),
          )}
        </div>
        {asking && (
          <>
            <div className="message user">
              <p>{asking.question}</p>
            </div>
            {live && (
              <div className="message assistant" aria-live="off">
                <Markdown text={live} renderPaper={paperLink} />
              </div>
            )}
            <p className="turnStatus listChatStatus" role="status">
              <span className="spinner" aria-hidden />
              {live
                ? "Writing. Quotes and suggested papers are checked at the end."
                : asking.searches.length
                  ? `Not settled by this list. Searching for ${asking.searches.join("; ")}…`
                  : `Looking through ${papers.length} papers…`}
            </p>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <form
        className="listChatForm"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(question);
        }}
      >
        <div className="composer">
          <textarea
            ref={box}
            aria-label="Ask about these papers"
            rows={2}
            value={question}
            maxLength={4000}
            placeholder="Ask about these papers…"
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void ask(question);
              }
            }}
          />
          <div className="composerBar">
            <span className="hint">{sees}</span>
            <button
              className="iconButton small send pushRight"
              type="submit"
              disabled={!question.trim() || !!asking || !messages}
              aria-label="Send"
              title={asking ? "Wait for the answer above" : "Send (Enter)"}
            >
              <ArrowRight />
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
