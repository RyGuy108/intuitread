"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { notebooks } from "@/lib/notebook-store";
import { notebookPassageHref } from "@/lib/passage-link";
import { useWindowTitle } from "@/lib/use-window-title";
import { beWindow, BLOCKED, canOpenWindows, forgetWindow, hasWindow, isAlone, notebookWindow, openNotebookWindow, showPaper } from "@/lib/windows";

import { ChevronLeft, PopOut, Stack } from "./icons";
import { NotebookEditor } from "./notebook-editor";
import type { Place } from "./notebook-nodes";

/** A notebook on its own page, with the notes beside the writing. It can have a window to itself. */
export function NotebookPage({ id }: { id: string }) {
  const router = useRouter();
  const address = useSearchParams();
  const [alone] = useState(() => isAlone(address.toString()));
  const [blocked, setBlocked] = useState(false);
  const notebook = notebooks.use()?.find((each) => each.id === id);
  useWindowTitle(notebook && (notebook.title || "Untitled notebook"));
  useEffect(() => {
    if (alone) return beWindow(notebookWindow(id), () => undefined);
    // Its own window was closed a moment ago, so this is where to come back to.
    if (!hasWindow(notebookWindow(id))) forgetWindow(notebookWindow(id));
  }, [alone, id]);
  const onOpen = useCallback(
    (place: Place) => {
      const where = showPaper(place.paperId, place);
      setBlocked(where === "blocked");
      if (where === "here") router.push(notebookPassageHref(place, id));
    },
    [router, id],
  );
  const backLabel = alone ? "Show your notebooks" : "Your notebooks";
  return (
    <main className="nbPage">
      {blocked && (
        <p className="error nbError" role="alert">
          {BLOCKED}{" "}
          <button type="button" className="textButton" onClick={() => setBlocked(false)}>
            Dismiss
          </button>
        </p>
      )}
      <NotebookEditor
        id={id}
        layout="page"
        onOpen={onOpen}
        onDeleted={alone ? () => window.close() : undefined}
        lead={
          <Link href="/?view=notebooks" className="iconButton" aria-label={backLabel} title={backLabel}>
            {alone ? <Stack /> : <ChevronLeft />}
          </Link>
        }
        tools={
          !alone &&
          canOpenWindows() && (
            <button
              type="button"
              className="iconButton"
              aria-label="Open in its own window"
              title="Open in its own window, to write beside a paper"
              onClick={() => (openNotebookWindow(id) ? router.push("/?view=notebooks") : setBlocked(true))}
            >
              <PopOut />
            </button>
          )
        }
      />
    </main>
  );
}
