"use client";

import { useEffect, useState } from "react";

import { type ChangesMade, client, type ListMessage } from "@/lib/api";
import { undoableChanges } from "@/lib/changes";

import { ChangesList } from "./changes-made";
import { Dialog } from "./dialog";

/**
 * What the library's AI assistant changed before it was taken out of the app, for as long as it can
 * be undone. A button that is not there when there is nothing to undo, as for anyone new.
 */
export function PastChanges({ onUndone }: { onUndone: () => void }) {
  const [changes, setChanges] = useState<Array<{ asked: string; answer: ListMessage }>>([]);
  const [open, setOpen] = useState(false);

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
    <>
      <button className="button" onClick={() => setOpen(true)}>
        Undo AI changes
      </button>
      {open && (
        <Dialog title="Changes made by the AI assistant" className="pastChanges" onClose={() => setOpen(false)}>
          <p className="hint">The assistant is no longer in the app. You can undo what it did for 30 days.</p>
          {changes.map(({ asked, answer }) => (
            <section key={answer.id}>
              <p>&ldquo;{asked}&rdquo;</p>
              {answer.extra.changes && (
                <ChangesList messageId={answer.id} changes={answer.extra.changes} onUndone={(made) => undone(answer.id, made)} />
              )}
            </section>
          ))}
        </Dialog>
      )}
    </>
  );
}
