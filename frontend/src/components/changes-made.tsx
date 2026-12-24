"use client";

import Link from "next/link";
import { useState } from "react";

import { client, type ChangesMade } from "@/lib/api";
import { changeLinks } from "@/lib/changes";

/** This many papers are named under a change; more are behind a click. */
const NAMED = 3;

function Titles({ titles }: { titles: string[] }) {
  const list = (
    <ul>
      {titles.map((title, index) => (
        <li key={index}>{title}</li>
      ))}
    </ul>
  );
  if (titles.length <= NAMED) return list;
  return (
    <details>
      <summary>Show the {titles.length} papers</summary>
      {list}
    </details>
  );
}

/** What the AI changed in the library for one message, as the app recorded it, with Undo. */
export function ChangesList({
  messageId,
  changes,
  here = "",
  onUndone,
}: {
  messageId: string;
  changes: ChangesMade;
  /** The page the chat is on, as its place in the API. */
  here?: string;
  onUndone: (changes: ChangesMade) => void;
}) {
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const links = changeLinks(changes.done, here);

  async function undo() {
    setUndoing(true);
    setError(null);
    try {
      const { kept } = await client.undoChanges(messageId);
      onUndone({ ...changes, undone: true, can_undo: false, kept });
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setUndoing(false);
    }
  }

  return (
    <section className={`changesMade ${changes.undone ? "undone" : ""}`} aria-label="Changes made">
      {changes.done.length > 0 && (
        <>
          <div className="changesHead">
            <h3>{changes.undone ? "Undone" : "Changes made"}</h3>
            {changes.can_undo && !changes.undone && (
              <button type="button" className="button small" disabled={undoing} onClick={() => void undo()}>
                {undoing ? "Undoing…" : "Undo"}
              </button>
            )}
          </div>
          <ul className="changesDone">
            {changes.done.map(({ text, titles }, index) => {
              const href = changes.undone ? null : links[index];
              return (
                <li key={index}>
                  <span className="changeText">{text}</span>
                  {href && (
                    <>
                      {" "}
                      <Link href={href} aria-label={`Open: ${text}`}>
                        Open
                      </Link>
                    </>
                  )}
                  {titles.length > 0 && <Titles titles={titles} />}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {[...changes.problems, ...(changes.kept ?? [])].map((note, index) => (
        <p key={index} className="hint">
          {note}
        </p>
      ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
