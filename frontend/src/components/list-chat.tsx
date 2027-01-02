"use client";

import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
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
import { useTyped } from "@/lib/typed";
import { StandIn } from "./answer-parts";
import { ChangesList } from "./changes-made";
import { ArrowRight, Close, QuoteIcon, Sparkle } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { ProposedChanges } from "./proposed-changes";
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

interface CitedPlace {
  paperId: string;
  page: number | null;
  quote: string | null;
}

/** A chat beside a notebook. It is about everything the reader has. */
export interface AskedFrom {
  /** What the writer is at as they ask, once it is saved. */
  writing: () => Promise<{ selection: string; paragraph: string }>;
  /** Open a cited passage, or a paper. */
  onOpen: (place: CitedPlace) => void;
  hrefOf: (place: CitedPlace) => string;
  onNotebook: (id: string) => void;
  /** Put the paper's own words where they are writing. An answer is never put there. */
  onInsert: (source: PassageSource, paper: ChatPaper | undefined) => void;
}

const paperName = (paper: ChatPaper | undefined, whole = false) =>
  paper ? authorsAndYear(paper.authors, paper.year) : `A paper no longer in ${whole ? "your library" : "this folder"}`;

/** The button in a page's header that opens and closes the chat beside it. */
export function AskButton({ open, onToggle, label = "Ask AI" }: { open: boolean; onToggle: () => void; label?: `Ask ${string}` | `${string} AI` }) {
  const named = label.endsWith(" AI") && !label.startsWith("Ask ");
  return (
    <button className={`button ${open ? "selected" : ""}`} aria-label={label} aria-expanded={open} aria-controls="list-chat" onClick={onToggle}>
      <Sparkle />
      {/* A phone has room only for "Ask" or "AI". */}
      <span>
        {named ? <span className="askWhat">{label.slice(0, -2)}</span> : "Ask"}
        {named ? "AI" : <span className="askWhat">{label.slice(3)}</span>}
      </span>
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
 * Questions about the papers in one literature review or folder, or from a notebook
 * about everything. In a folder or a notebook the papers themselves are read, so its answers link
 * to passages inside them.
 */
export function ListChat({
  path,
  open,
  name,
  papers,
  intro,
  first,
  sees,
  starters,
  organize,
  folderId = null,
  passagesBack,
  notebook,
  sent,
  onSent,
  onShowPaper,
  onAdded,
  onChanged,
  onClose,
}: {
  path: ListPath;
  open: boolean;
  /** What stands above the chat, where it has a name of its own. */
  name?: string;
  papers: ChatPaper[];
  /** What can be asked. */
  intro: string;
  /** What comes before the conversation. */
  first?: React.ReactNode;
  /** What of the papers the AI is given, said under the question box. */
  sees: string;
  starters: string[];
  /** For a folder: what to start with for a way to organize it, which the reader then approves. */
  organize?: string;
  /** Where papers it suggests are added. */
  folderId?: string | null;
  /** For a folder: the library's address, which a cited passage's page leads back to. */
  passagesBack?: string;
  notebook?: AskedFrom;
  /** A question the reader asked elsewhere on the page, until it is taken up. */
  sent?: string | null;
  onSent?: () => void;
  onShowPaper: (id: string) => void;
  onAdded: () => void;
  /** Changes proposed here were made in the library, or undone. */
  onChanged?: () => void;
  /** Left out where the chat is one of several tabs. */
  onClose?: () => void;
}) {
  const [messages, setMessages] = useState<ListMessage[] | null>(null);
  const [question, setQuestion] = useTyped(`ask.${path}`);
  const [asking, setAsking] = useState<{ question: string; text: string; searches: string[]; step: string } | null>(null);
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

  const renews = open && (messages?.length ?? 0) > 0;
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
    if (area && following.current && (asking || messages?.length)) area.scrollTop = area.scrollHeight;
  }, [messages, asking, open]);

  async function ask(text: string, organizing = false) {
    if (!text.trim() || asking || !messages) return;
    following.current = true;
    setError(null);
    setQuestion("");
    setAsking({ question: text.trim(), text: "", searches: [], step: "" });
    try {
      const added = await client.askList(
        path,
        text.trim(),
        storedLevel(),
        (soFar) => setAsking((now) => now && { ...now, text: soFar }),
        (searches) => setAsking((now) => now && { ...now, searches }),
        (step) => setAsking((now) => now && { ...now, step }),
        organizing ? { organize: true } : await notebook?.writing(),
      );
      setMessages((now) => [...(now ?? []), ...added]);
    } catch (caught) {
      setError((caught as Error).message);
      setQuestion((typed) => typed || text); // to send again without retyping
    } finally {
      setAsking(null);
    }
  }

  const askSent = useEffectEvent((question: string) => {
    onSent?.();
    void ask(question);
  });
  const ready = !!messages && !asking;
  useEffect(() => {
    if (!sent || !ready) return;
    const timer = setTimeout(() => askSent(sent));
    return () => clearTimeout(timer);
  }, [sent, ready]);

  function undone(id: string, changes: ChangesMade) {
    setMessages((now) => now && now.map((m) => (m.id === id ? { ...m, extra: { ...m.extra, changes } } : m)));
    onChanged?.();
  }

  function settled(message: ListMessage) {
    setMessages((now) => now && now.map((m) => (m.id === message.id ? message : m)));
    if (message.extra.changes) onChanged?.();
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
  const notebookLink = (id: string, title: React.ReactNode) =>
    path === `notebooks/${id}` ? (
      <>this notebook</>
    ) : (
      <button type="button" className="paperRef" onClick={() => notebook?.onNotebook(id)}>
        {title}
      </button>
    );

  const inside = passagesBack !== undefined || !!notebook;
  // Nothing in an empty folder can be asked about. In a map or review, the AI can search for papers.
  const nothingToAsk = passagesBack !== undefined && !papers.length;
  const citation = (source: PassageSource | undefined, label: React.ReactNode) => {
    if (!source) return label;
    if (notebook) {
      return (
        <Link
          className="citeRef"
          href={notebook.hrefOf(placeOf(source))}
          prefetch={false}
          title={shownQuote(source.quote)}
        >
          {label}
        </Link>
      );
    }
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
        <h2>{name ?? (notebook ? "Ask about your work" : inside ? "Ask these papers" : "Ask AI")}</h2>
        <span className="headerSpacer" />
        {!!messages?.length && !asking && (
          <ConfirmButton
            label="Clear"
            question="Clear this conversation?"
            confirmLabel="Clear"
            onConfirm={() => void client.clearListChat(path).then(() => setMessages([]), (caught: Error) => setError(caught.message))}
          />
        )}
        {onClose && (
          <button className="iconButton" onClick={onClose} aria-label="Close the chat" title="Close">
            <Close />
          </button>
        )}
      </header>
      <div
        ref={scroller}
        className="listChatBody"
        onScroll={(event) => {
          const area = event.currentTarget;
          following.current = area.scrollHeight - area.scrollTop - area.clientHeight < 40;
        }}
      >
        {first}
        {messages === null && <p className="hint">Loading…</p>}
        {empty && (
          <>
            <p className="listChatIntro">{intro}</p>
            <ul className="starters" aria-label="Things to start with">
              {starters.map((starter) => (
                <li key={starter}>
                  <button type="button" onClick={() => void ask(starter)}>
                    {starter}
                  </button>
                </li>
              ))}
              {organize && (
                <li>
                  <button type="button" onClick={() => void ask(organize, true)}>
                    {organize}
                  </button>
                </li>
              )}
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
                  renderNotebook={notebookLink}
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
                          <CitedPassage source={source} paper={papers.find((p) => p.id === source.paper_id)} back={passagesBack} notebook={notebook} />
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
                {message.extra.proposal && (
                  <ProposedChanges messageId={message.id} proposal={message.extra.proposal} onSettled={settled} />
                )}
                {message.extra.changes && (
                  <ChangesList
                    messageId={message.id}
                    changes={message.extra.changes}
                    here={path}
                    onUndone={(changes) => undone(message.id, changes)}
                  />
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
                    {inside && !message.extra.changes ? "Also looked in the papers for" : "Searched for"} {message.extra.searched.join("; ")}.
                    {!!message.extra.search_failed?.length &&
                      ` No answer from ${message.extra.search_failed.map((name) => SOURCE[name] ?? name).join(", ")}, so papers may be missing.`}
                  </p>
                )}
                <StandIn model={message.extra.stand_in} />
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
                <Markdown text={live} renderPaper={paperLink} renderNotebook={notebookLink} />
              </div>
            )}
            <p className="turnStatus listChatStatus" role="status">
              <span className="spinner" aria-hidden />
              {live
                ? inside
                  ? "Writing. The passages open once the answer is checked."
                  : "Writing. Quotes and suggested papers are checked at the end."
                : asking.step
                  ? `${asking.step}…`
                : asking.searches.length
                  ? inside
                    ? `Looking in the papers again, for ${asking.searches.join("; ")}…`
                    : `Not settled by this list. Searching for ${asking.searches.join("; ")}…`
                  : notebook
                    ? "Looking through your papers, notes and notebooks…"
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
            aria-label={notebook ? "Ask about your work" : "Ask about these papers"}
            rows={2}
            value={question}
            maxLength={4000}
            placeholder={organize ? "Ask a question, or how to organize this…" : "Ask a question…"}
            disabled={nothingToAsk}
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

const placeOf = (source: PassageSource): CitedPlace => ({
  paperId: source.paper_id,
  page: source.page_number,
  quote: source.kind === "note" || source.kind === "summary" ? null : source.quote,
});

function CitedPassage({
  source,
  paper,
  back,
  notebook,
}: {
  source: PassageSource;
  paper: ChatPaper | undefined;
  back?: string;
  notebook?: AskedFrom;
}) {
  const name = paperName(paper, !!notebook);
  if (!notebook) {
    return (
      <SourceLink source={source} href={sourceHref(source, back)}>
        {name}
      </SourceLink>
    );
  }
  return (
    <>
      <SourceLink source={source} onOpen={() => notebook.onOpen(placeOf(source))}>
        {name}
      </SourceLink>
      {placeOf(source).quote && source.page_number && (
        <button type="button" className="button small" onClick={() => notebook.onInsert(source, paper)} title="Put the paper’s words where you are writing">
          Insert
        </button>
      )}
    </>
  );
}

/** Opens the papers behind an answer as a reference list. Left out when it names none, or only
 * says what it did with them. */
function AnswerReferences({ message, onShow }: { message: ListMessage; onShow: (references: ReferencesOf) => void }) {
  const library = usePaperTitles();
  const ids = papersInAnswer(message.content, message.quotes).filter((id) => library.some((paper) => paper.id === id));
  if (!ids.length || message.extra.changes || message.extra.proposal) return null;
  return (
    <button type="button" className="textButton answerReferences" onClick={() => onShow({ name: "This answer", ids, inOrder: true })}>
      <QuoteIcon /> {ids.length === 1 ? "Reference for its paper" : `References for its ${ids.length} papers`}
    </button>
  );
}
