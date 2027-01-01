"use client";

import { useEffect, useState } from "react";

import { client, type TrashedNotebook } from "@/lib/api";
import { deleteForGood, recoverNotebook } from "@/lib/notebook-trash";

import { Dialog } from "./dialog";

const DAY_MS = 86_400_000;
const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const daysLeft = (ends: string) => {
  const days = Math.max(1, Math.ceil((new Date(ends).getTime() - Date.now()) / DAY_MS));
  return `${days} ${days === 1 ? "day" : "days"} left`;
};

/** The deleted notebooks, for the 30 days that they can be recovered. */
export function NotebookTrash({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<TrashedNotebook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** The one that is about to be deleted for good. */
  const [ending, setEnding] = useState<string | null>(null);
  useEffect(() => {
    client.notebookTrash().then(setList, (caught: Error) => setError(caught.message));
  }, []);

  async function run(id: string, work: (id: string) => Promise<void>) {
    setBusy(id);
    setError(null);
    try {
      await work(id);
      setList((now) => now?.filter((each) => each.id !== id) ?? null);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
      setEnding(null);
    }
  }

  return (
    <Dialog title="Deleted notebooks" className="trashDialog" onClose={onClose}>
      <p className="hint">A notebook stays here for 30 days and is then deleted for good.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!list && !error && (
        <p className="hint" role="status">
          <span className="spinner" aria-hidden /> Loading…
        </p>
      )}
      {list?.length === 0 && <p role="status">No deleted notebooks.</p>}
      <ul className="trashList">
        {list?.map((each) => (
          <li key={each.id}>
            <div>
              <strong>{each.title || "Untitled notebook"}</strong>
              <p>
                Deleted {DATE.format(new Date(each.deleted_at))} · {daysLeft(each.ends_at)}
              </p>
            </div>
            {ending === each.id ? (
              <>
                <button type="button" className="button small" autoFocus disabled={!!busy} onClick={() => setEnding(null)}>
                  Cancel
                </button>
                <button type="button" className="button small danger" disabled={!!busy} onClick={() => void run(each.id, deleteForGood)}>
                  Delete for good
                </button>
              </>
            ) : (
              <>
                <button type="button" className="textButton quiet" disabled={!!busy} aria-label={`Delete “${each.title || "Untitled notebook"}” for good`} onClick={() => setEnding(each.id)}>
                  Delete now
                </button>
                <button type="button" className="button small" disabled={!!busy} aria-label={`Recover “${each.title || "Untitled notebook"}”`} onClick={() => void run(each.id, recoverNotebook)}>
                  Recover
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
