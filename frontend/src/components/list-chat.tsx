"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { storedLevel } from "@/lib/ahead";
import { type ChangesMade, client, type ListMessage, type ListPath, type PassageSource } from "@/lib/api";
import { isComposing } from "@/lib/composing";
import { authorsAndYear } from "@/lib/format";
import { keepWhileReading } from "@/lib/keep-while-reading";
import { laterComponent } from "@/lib/later";
import { showable } from "@/lib/live-answer";
import { usePaperTitles } from "@/lib/paper-titles";
import { sourceHref } from "@/lib/passage-link";
import { papersInAnswer } from "@/lib/reference-list";
import { shownQuote } from "@/lib/quotes";
import { useOnReturn, withNew } from "@/lib/use-on-return";
import { ChangesList } from "./changes-made";
import { ArrowRight, Close, QuoteIcon, Sparkle } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import type { ReferencesOf } from "./references-dialog";
import { SOURCE, SuggestedPapers } from "./paper-suggestions";
import { SourceLink } from "./source-link";

const ReferencesDialog = laterComponent(() => import("./references-dialog").then((code) => code.ReferencesDialog));

export interface ChatPaper {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
}

/** Windows this narrow show the chat over the page and not beside it (see .listChat). */
export const CHAT_COVERS = "(max-width: 960px)";

const paperName = (paper?: ChatPaper) =>
  paper ? authorsAndYear(paper.authors, paper.year) : "A paper no longer in this folder";

/** Said where a chat introduces itself. */
const CAN_CHANGE =
  "You can also tell it what to do: make and sort folders, build and reorder reading maps, find and add papers, delete papers, or mark them read. It does it right away, and you can undo it.";

/** The same for the chat about the whole library, which is there to get things done. */
const DOES_THINGS =
  "It does things for you, like making and sorting folders, building and reordering reading maps, finding and adding papers, deleting papers, and marking them read. It does it right away, and you can undo it.";

/** The button in a page's header that opens and closes the chat beside it. */
export function AskButton({ open, onToggle, label = "Ask AI" }: { open: boolean; onToggle: () => void; label?: string }) {
  return (
    <button className={`button ${open ? "selected" : ""}`} aria-expanded={open} aria-controls="list-chat" onClick={onToggle}>
      <Sparkle /> {label}
    </button>
  );
}

/**
 * The page with its chat beside it. The chat is made the first time it is opened and then only
 * hidden, so a half-typed question or an answer being written survives closing it.
 */
export function WithListChat({
  open,
  chat,
  label = "Ask about these papers",
  children,
}: {
  open: boolean;
  chat: React.ReactNode;
  /** What the chat is, for screen readers. */
  label?: string;
  children: React.ReactNode;
}) {
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  return (
    <div className={`withChat ${open ? "chatOpen" : ""}`}>
      {children}
      {used && (
        <aside id="list-chat" className="listChat" aria-label={label} hidden={!open}>
          {chat}
        </aside>
      )}
    </div>
  );
}

/**
 * Questions about the papers in one literature review, reading map or folder, or about the whole
 * library, and requests to change something there. In a folder the papers themselves are read, so
 * its answers link to passages inside them.
 */
export function ListChat({
  path,
  open,
  papers,
  intro,
  sees,
  starters,
  folderId = null,
  passagesBack,
  onShowPaper,
  onAdded,
  onChanged,
  onClose,
}: {
  path: ListPath;
  open: boolean;
  papers: ChatPaper[];
  /** What can be asked. Left out for the library's assistant, which says what it does instead. */
  intro?: string;
  /** What of the papers the AI is given, said under the question box. */
  sees: string;
  starters: string[];
  /** Where papers it suggests are added. */
  folderId?: string | null;
  /** For a folder: the library's address, which a cited passage's page leads back to. */
  passagesBack?: string;
  onShowPaper: (id: string) => void;
  onAdded: () => void;
  /** The AI has changed something in the library, or that was undone. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<ListMessage[] | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState<{ question: string; text: string; searches: string[]; doing: string | null; organizing: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [references, setReferences] = useState<ReferencesOf | null>(null);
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

  // The library's assistant keeps nothing between requests worth renewing.
  const renews = open && path !== "assistant" && (messages?.length ?? 0) > 0;
  useEffect(() => {
    if (renews) return keepWhileReading(() => void client.keepListReady(path).catch(() => undefined));
  }, [renews, path]);

  useOnReturn(() => {
    if (asking || !messages) return;
    client.listChat(path).then((saved) => setMessages((now) => now && withNew(now, saved)), () => undefined);
  });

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
    setAsking({ question: text.trim(), text: "", searches: [], doing: null, organizing: false });
    try {
      const added = await client.askList(
        path,
        text.trim(),
        storedLevel(),
        (soFar) => setAsking((now) => now && { ...now, text: soFar }),
        (searches) => setAsking((now) => now && { ...now, searches, doing: null }),
        (doing) => setAsking((now) => now && { ...now, doing, organizing: true }),
      );
      if (added.some((message) => message.extra.changes?.done.length)) onChanged();
      setMessages((now) => [...(now ?? []), ...added]);
    } catch (caught) {
      setError((caught as Error).message);
      setQuestion((typed) => typed || text); // to send again without retyping
    } finally {
      setAsking(null);
    }
  }

  function undone(id: string, changes: ChangesMade) {
    setMessages((now) => now && now.map((m) => (m.id === id ? { ...m, extra: { ...m.extra, changes } } : m)));
    onChanged();
  }

  const library = usePaperTitles();
  const paperLink = useCallback(
    (id: string, title: React.ReactNode) => {
      const paper = papers.find((p) => p.id === id);
      if (!paper) {
        // One that has since left the list opens from the library; one deleted there is only named.
        const owned = library.some((p) => p.id === id);
        return owned ? (
          <Link className="paperRef" href={`/papers/${id}`} prefetch={false}>
            {title}
          </Link>
        ) : (
          <cite>{title}</cite>
        );
      }
      return (
        <button type="button" className="paperRef" title={paper.title} onClick={() => onShowPaper(id)}>
          {paperName(paper)}
        </button>
      );
    },
    [papers, library, onShowPaper],
  );

  const inside = passagesBack !== undefined;
  const everything = path === "assistant";
  const citation = (source: PassageSource | undefined, label: React.ReactNode) => {
    if (!source) return label;
    return (
      <Link className="citeRef" href={sourceHref(source, passagesBack)} prefetch={false} title={shownQuote(source.quote)}>
        {label}
      </Link>
    );
  };

  const empty = messages?.length === 0 && !asking;
  const live = asking ? showable(asking.text) : "";

  return (
    <>
      <header className="listChatHead">
        <h2>{inside ? "Ask this folder" : everything ? "AI assistant" : "Ask AI"}</h2>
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
            {intro && <p className="listChatIntro">{intro}</p>}
            <p className="listChatIntro">{everything ? DOES_THINGS : CAN_CHANGE}</p>
            <ul className="starters" aria-label="Things to start with">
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
                <Markdown
                  text={message.content}
                  renderPaper={paperLink}
                  renderCitation={(index, label) => citation(message.quotes[index], label)}
                />
                {inside && message.quotes.length > 0 && (
                  <details className="citedPassages">
                    <summary>
                      {message.quotes.length === 1 ? "The passage it cites" : `The ${message.quotes.length} passages it cites`}
                    </summary>
                    <ul className="passages">
                      {message.quotes.map((source, index) => (
                        <li key={index}>
                          <SourceLink source={source} href={sourceHref(source, passagesBack)}>
                            {paperName(papers.find((p) => p.id === source.paper_id))}
                          </SourceLink>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {!inside && message.quotes.length > 0 && (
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
                <AnswerReferences message={message} onShow={setReferences} />
                {message.extra.changes && (
                  <ChangesList
                    messageId={message.id}
                    changes={message.extra.changes}
                    here={path}
                    onUndone={(changes) => undone(message.id, changes)}
                  />
                )}
                {(message.papers.length > 0 || !!message.extra.not_found?.length || !!message.extra.unchecked?.length) && (
                  <section aria-label={everything ? "Papers not in your library" : "Papers not in this list"}>
                    <h3>{everything ? "Not in your library" : "Not in this list"}</h3>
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
                    {inside && !message.extra.changes ? "Also looked in the papers for" : "Searched for"} {message.extra.searched.join("; ")}.
                    {!!message.extra.search_failed?.length &&
                      ` No answer from ${message.extra.search_failed.map((name) => SOURCE[name] ?? name).join(", ")}, so papers may be missing.`}
                  </p>
                )}
                {!!message.extra.unread?.length && (
                  <p className="hint listSearched">
                    Left out, as the PDF has no text (a scan, for example): {message.extra.unread.join("; ")}.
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
                ? inside
                  ? "Writing. The passages open once the answer is checked."
                  : "Writing. Quotes and suggested papers are checked at the end."
                : asking.doing
                  ? `${asking.doing}…`
                : asking.searches.length
                  ? inside && !asking.organizing
                    ? `Looking in the papers again, for ${asking.searches.join("; ")}…`
                    : `${asking.organizing ? "" : "Not settled by this list. "}Searching for ${asking.searches.join("; ")}…`
                  : everything
                    ? "Working on it…"
                    : `Looking through ${papers.length === 1 ? "1 paper" : `${papers.length} papers`}…`}
            </p>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      {references && createPortal(<ReferencesDialog of={references} onChanged={onAdded} onClose={() => setReferences(null)} />, document.body)}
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
            aria-label={everything ? "Say what to do" : "Ask about these papers, or say what to change"}
            rows={2}
            value={question}
            maxLength={4000}
            placeholder={everything ? "Say what to do…" : "Ask, or say what to change…"}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !isComposing(event)) {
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

/** Opens the papers behind an answer as a reference list. Left out when it names none, or only
 * says what it did with them. */
function AnswerReferences({ message, onShow }: { message: ListMessage; onShow: (references: ReferencesOf) => void }) {
  const library = usePaperTitles();
  const ids = papersInAnswer(message.content, message.quotes).filter((id) => library.some((paper) => paper.id === id));
  if (!ids.length || message.extra.changes) return null;
  return (
    <button type="button" className="textButton answerReferences" onClick={() => onShow({ name: "This answer", ids, inOrder: true })}>
      <QuoteIcon /> {ids.length === 1 ? "Reference for its paper" : `References for its ${ids.length} papers`}
    </button>
  );
}
