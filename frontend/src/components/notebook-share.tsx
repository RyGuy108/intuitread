"use client";

import { useEffect, useRef, useState } from "react";

import { client, type NotebookShare } from "@/lib/api";

import { Dialog } from "./dialog";

const DAY = 86_400_000;
const LONG = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" });

/** A day as a date field has it, where the reader is. */
const dayOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const inDays = (days: number) => dayOf(new Date(Date.now() + days * DAY));
/** A link works until that day is over. */
const endOf = (day: string) => new Date(`${day}T23:59:59`).toISOString();

/** Makes the link for others to read a notebook and comment on it, and turns it off. */
export function ShareDialog({ notebookId, title, onClose }: { notebookId: string; title: string; onClose: () => void }) {
  const [share, setShare] = useState<NotebookShare | null>(null);
  const [day, setDay] = useState(() => inDays(14));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    client.notebookShare(notebookId).then(
      (found) => {
        setShare(found);
        if (found.expires_at) setDay(dayOf(new Date(found.expires_at)));
      },
      (caught: Error) => setError(caught.message),
    );
  }, [notebookId]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const make = () =>
    run(async () => {
      setShare(await client.shareNotebook(notebookId, endOf(day)));
      setCopied(false);
    });
  const moveTo = (next: string) => {
    setDay(next);
    if (share?.expires_at && next) void run(async () => setShare({ ...(await client.changeNotebookShare(notebookId, endOf(next))), link: share.link }));
  };
  async function copy() {
    field.current?.select();
    await navigator.clipboard.writeText(share!.link!).then(() => setCopied(true), () => setError("Copying didn’t work. The link is selected: press Ctrl+C or ⌘C."));
  }

  return (
    <Dialog title={`Share for comments: ${title.trim() || "Untitled notebook"}`} className="shareDialog" onClose={onClose}>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!share ? (
        !error && (
          <p className="hint" role="status">
            <span className="spinner" aria-hidden /> Loading…
          </p>
        )
      ) : !share.available ? (
        <>
          <p className="folderAbout">This IntuitRead runs on your own computer, where nobody else can open a link. Sharing for comments needs a copy that is hosted on the web.</p>
          <p className="folderAbout">To get comments now, send the notebook as a Word document or a PDF, from Export.</p>
        </>
      ) : (
        <>
          <p className="folderAbout">
            Anyone with the link can read this notebook as it is when they open it, and comment on it. They can’t change the writing or see anything else: not your library, notes, chats, PDFs or earlier versions. Of a figure from a paper they
            see the caption and citation. Your own comments stay private, except your replies to theirs.
          </p>
          {share.link ? (
            <>
              <div className="shareLink">
                <input ref={field} readOnly aria-label="Link" value={share.link} onFocus={(event) => event.target.select()} />
                <button type="button" className="button primary" autoFocus onClick={() => void copy()}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="hint">Copy it now: it isn’t kept, so it can’t be shown again.</p>
            </>
          ) : (
            share.expires_at && <p>A link is on until {LONG.format(new Date(share.expires_at))}.</p>
          )}
          <label className="shareEnd">
            {share.expires_at ? "Ends after" : "The link ends after"}
            <input type="date" value={day} min={inDays(0)} max={inDays(365)} disabled={busy} required onChange={(event) => moveTo(event.target.value)} />
          </label>
          <div className="detailsActions">
            {share.expires_at && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await client.unshareNotebook(notebookId);
                    setShare({ ...share, expires_at: null, link: null });
                  })
                }
              >
                Turn off
              </button>
            )}
            {!share.link && (
              <button type="button" className={`button ${share.expires_at ? "" : "primary"}`} disabled={busy || !day} onClick={() => void make()} title={share.expires_at ? "The one that is on stops working" : undefined}>
                {share.expires_at ? "Make a new link" : "Make a link"}
              </button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}
