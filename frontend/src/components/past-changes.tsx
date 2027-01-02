"use client";

import { useEffect, useState } from "react";

import { type ChangesMade, client, type ListMessage } from "@/lib/api";
import { undoableChanges } from "@/lib/changes";

import { ChangesList } from "./changes-made";

/**
 * What the library's AI assistant changed before it was taken out of the app, for as long as it can
 * be undone. It stands in the chat of the workspace, and is not there when there is nothing to undo, as for anyone new.
 */
export function PastChanges({ onUndone }: { onUndone: () => void }) {
  const [changes, setChanges] = useState<Array<{ asked: string; answer: ListMessage }>>([]);

  useEffect(() => {
    let gone = false;
    client.pastAssistantChat().then(
      (messages) => !gone && setChanges(undoableChanges(messages, Date.now())),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, []);

  function undone(id: string, made: ChangesMade) {
    setChanges((now) =>
      now.map((one) => (one.answer.id === id ? { ...one, answer: { ...one.answer, extra: { ...one.answer.extra, changes: made } } } : one)),
    );
    onUndone();
  }

  if (!changes.length) return null;
  return (
    <details className="pastChanges">
      <summary>Undo AI changes</summary>
      <p className="hint">Made by the earlier AI assistant, which is no longer in the app. You can undo each for 30 days.</p>
      {changes.map(({ asked, answer }) => (
        <section key={answer.id}>
          <p>&ldquo;{asked}&rdquo;</p>
          {answer.extra.changes && (
            <ChangesList messageId={answer.id} changes={answer.extra.changes} onUndone={(made) => undone(answer.id, made)} />
          )}
        </section>
      ))}
    </details>
  );
}
