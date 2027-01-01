"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { dismissTrashed, openAgain, recoverNotebook, useTrashed } from "@/lib/notebook-trash";

const NOTE_MS = 12_000;

/** Says that a notebook was deleted, for a while, and undoes it. One per page. */
export function TrashedNote() {
  const trashed = useTrashed();
  return trashed && <Note key={trashed.id} {...trashed} />;
}

function Note({ id, title, wasOpen }: NonNullable<ReturnType<typeof useTrashed>>) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // It stays while someone is at it.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || busy) return;
    const timer = setTimeout(dismissTrashed, NOTE_MS);
    return () => clearTimeout(timer);
  }, [held, busy, error]);
  return (
    <p
      className="duplicateNote moveNote"
      role="status"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>
        {error ?? (
          <>
            <strong>{title || "Untitled notebook"}</strong> was deleted. It stays under Deleted notebooks for 30 days.
          </>
        )}
      </span>
      <button
        type="button"
        className="button small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          recoverNotebook(id).then(() => {
            if (wasOpen && !openAgain(id)) router.push(`/notebooks/${id}`);
          }, (caught: Error) => {
            setError(caught.message);
            setBusy(false);
          });
        }}
      >
        Undo
      </button>
      <button type="button" className="textButton" onClick={dismissTrashed}>
        Dismiss
      </button>
    </p>
  );
}
