"use client";

import type { JSONContent } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";

import { useAccount } from "@/lib/account";
import { client, type NotebookAIUse, type NotebookSummary } from "@/lib/api";
import { keepDraft, notebookRecordDraft, readDraft } from "@/lib/drafts";
import type { Works } from "@/lib/notebook-citations";
import { toHtml, toMarkdown } from "@/lib/notebook-export";
import { recordOf } from "@/lib/notebook-record";
import { libraryPapers, readerNotes } from "@/lib/notebook-store";

import { useCopy } from "./cite-tools";
import { Dialog } from "./dialog";
import { Copy, Download } from "./icons";

/** A record of how the notebook was written, to look over, then copy or download. */
export function RecordDialog({
  notebook,
  doc,
  works,
  onWord,
  onClose,
}: {
  notebook: NotebookSummary;
  /** The writing as it is now. */
  doc: JSONContent;
  works: Works;
  onWord: (record: ReturnType<typeof recordOf>) => Promise<void>;
  onClose: () => void;
}) {
  const account = useAccount();
  const papers = libraryPapers.use();
  const notes = readerNotes.use();
  const [ai, setAI] = useState<NotebookAIUse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(() => readDraft(notebookRecordDraft(notebook.id)) ?? "");
  const [busy, setBusy] = useState(false);
  const [copied, copy] = useCopy();
  const [now] = useState(() => new Date());

  useEffect(() => {
    client.notebookAIUse(notebook.id).then(setAI, (caught: Error) => setError(caught.message));
  }, [notebook.id]);

  const name = account?.user?.name ?? null;
  const record = useMemo(
    () => ai && papers && notes && recordOf({ title: notebook.title, name, notebook, doc, works, papers, notes, ai, checked, now }),
    [ai, papers, notes, notebook, name, doc, works, checked, now],
  );
  const html = useMemo(() => record && toHtml(record), [record]);

  return (
    <Dialog title="Record of how this was written" className="nbRecordDialog" onClose={onClose}>
      <p>For an advisor, a committee or a journal: the passage behind each claim, your notes with their dates, and what AI was used for.</p>
      {html ? (
        // Links lead out of the app, so that the dialog stays.
        <div
          className="nbRecord"
          tabIndex={0}
          role="region"
          aria-label="Preview"
          onClick={(event) => {
            const link = (event.target as Element).closest("a");
            if (!link) return;
            event.preventDefault();
            window.open(link.href, "_blank", "noopener,noreferrer");
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        !error && <p role="status">Gathering your notes and sources…</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <label className="nbRecordChecked">
        <span>How did you check what the AI told you, and what did it change? (optional)</span>
        <textarea
          rows={3}
          value={checked}
          onChange={(event) => {
            setChecked(event.target.value);
            keepDraft(notebookRecordDraft(notebook.id), event.target.value);
          }}
        />
      </label>
      <div className="detailsActions">
        <button type="button" className="button" disabled={!record} onClick={() => record && copy("record", toMarkdown(record), toHtml(record))}>
          <Copy /> {copied === "record" ? "Copied" : "Copy"}
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!record || busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            onWord(record!)
              .catch((caught: Error) => setError(caught.message))
              .finally(() => setBusy(false));
          }}
        >
          <Download /> {busy ? "Making the Word document…" : "Download as Word"}
        </button>
      </div>
    </Dialog>
  );
}
