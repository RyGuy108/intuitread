"use client";

import { useEffect, useRef, useState } from "react";

import { client, LEVELS, type Level, type LibraryMessage } from "@/lib/api";

import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { SuggestedPapers } from "./paper-suggestions";

const LEVEL_KEY = "intuitread.level";
const EXAMPLES = [
  "I'm new to diffusion models. What should I read, and in what order?",
  "How do the papers in my library relate to each other?",
  "What's missing from my library on retrieval-augmented generation?",
];

/** A chat that sees every paper in the library: ask anything, or ask for a reading path. */
export function LibraryAssistant({
  folderId,
  folderName,
  onClose,
  onAdded,
}: {
  /** New papers go into this folder (the one open in the library), or Unfiled. */
  folderId: string | null;
  folderName: string | null;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [messages, setMessages] = useState<LibraryMessage[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>(() => {
    if (typeof window === "undefined") return "undergrad";
    const stored = window.localStorage.getItem(LEVEL_KEY);
    return LEVELS.find((l) => l.value === stored)?.value ?? "undergrad";
  });
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    client.libraryChat().then(setMessages, (caught: Error) => setError(caught.message));
  }, []);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, pending]);

  async function send(text: string) {
    const asked = text.trim();
    if (!asked || pending) return;
    setQuestion("");
    setPending(asked);
    setError(null);
    try {
      const added = await client.askLibrary(asked, level);
      setMessages((current) => [...current, ...added]);
    } catch (caught) {
      setError((caught as Error).message);
      setQuestion(asked);
    } finally {
      setPending(null);
    }
  }

  return (
    <aside className="libAssistant" aria-label="Library assistant">
      <header className="assistantHead">
        <h2>Ask about your library</h2>
        <label className="levelPicker">
          <span className="visuallyHidden">Explanation level</span>
          <select
            value={level}
            onChange={(event) => {
              const next = event.target.value as Level;
              setLevel(next);
              window.localStorage.setItem(LEVEL_KEY, next);
            }}
          >
            {LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <button className="iconButton" onClick={onClose} aria-label="Close the assistant" title="Close">
          ×
        </button>
      </header>
      <div className="assistantBody">
        {messages.length === 0 && !pending && (
          <div className="emptyPanel">
            <p>
              This assistant reads every paper in your library. Ask what to read on a topic and it picks the most
              important papers, puts them in reading order and lets you add them in one click. Every paper it
              suggests is looked up in Semantic Scholar, OpenAlex or arXiv first, so it can&apos;t offer one that
              doesn&apos;t exist.
            </p>
            <ul className="exampleList">
              {EXAMPLES.map((example) => (
                <li key={example}>
                  <button className="textButton" onClick={() => void send(example)}>
                    {example}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {messages.map((message) => (
          <div key={message.id} className={`message ${message.role}`}>
            {message.role === "user" ? (
              <p>{message.content}</p>
            ) : (
              <>
                <Markdown text={message.content} />
                {(message.papers.length > 0 ||
                  !!message.extra.not_found?.length ||
                  !!message.extra.unchecked?.length) && (
                  <SuggestedPapers
                    papers={message.papers}
                    notFound={message.extra.not_found}
                    unchecked={message.extra.unchecked}
                    folderId={folderId}
                    onAdded={onAdded}
                  />
                )}
              </>
            )}
          </div>
        ))}
        {pending && (
          <div className="message user queued active">
            <p>{pending}</p>
            <p className="turnStatus" role="status">
              <span className="spinner" aria-hidden />
              Thinking, then checking each paper it suggests…
            </p>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>
      <form
        className="askForm assistantForm"
        onSubmit={(event) => {
          event.preventDefault();
          void send(question);
        }}
      >
        <textarea
          aria-label="Ask about your library"
          rows={3}
          value={question}
          placeholder="Ask anything, or name a topic to get a reading path…"
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(question);
            }
          }}
        />
        <div className="panelActions">
          <button className="button primary" type="submit" disabled={!question.trim() || !!pending}>
            Ask
          </button>
          <span className="hint">Added papers go to {folderName ?? "Unfiled"}.</span>
          {messages.length > 0 && (
            <span className="pushRight">
              <ConfirmButton
                label="Clear"
                question="Clear this conversation?"
                confirmLabel="Clear"
                onConfirm={() =>
                  void client.clearLibraryChat().then(
                    () => setMessages([]),
                    (caught: Error) => setError(caught.message),
                  )
                }
              />
            </span>
          )}
        </div>
      </form>
    </aside>
  );
}
