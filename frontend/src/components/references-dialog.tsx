"use client";

import { useEffect, useState } from "react";

import { client, type Paper } from "@/lib/api";
import { refreshPaperTitles } from "@/lib/paper-titles";

import { Dialog } from "./dialog";
import { PaperDetailsDialog } from "./paper-details";
import { ReferenceList } from "./reference-list";

/** What a reference list is asked for: papers of the library, by id. */
export interface ReferencesOf {
  /** Names the downloaded files, and the list when it is a folder's. */
  name: string;
  ids: string[];
  /** Number the papers in this order, as an answer cites them. */
  inOrder?: boolean;
}

/** The reader's own papers as a reference list: a folder's, those selected, or those behind an answer. */
export function ReferencesDialog({ of, onChanged, onClose }: { of: ReferencesOf; onChanged?: () => void; onClose: () => void }) {
  const [papers, setPapers] = useState<Paper[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Paper | null>(null);

  useEffect(() => {
    let stopped = false;
    client.papersToCite(of.ids).then(
      (found) => !stopped && setPapers(found),
      (caught: Error) => !stopped && setError(caught.message),
    );
    return () => {
      stopped = true;
    };
  }, [of]);

  if (editing)
    return (
      <PaperDetailsDialog
        paper={editing}
        onLookUp={(query) => client.lookupDetails(editing.id, query)}
        onSave={async (details) => {
          const updated = await client.updatePaper(editing.id, details);
          setPapers((now) => now && now.map((paper) => (paper.id === updated.id ? updated : paper)));
          if (updated.title !== editing.title) void refreshPaperTitles();
          setEditing(null);
          onChanged?.();
        }}
        onClose={() => setEditing(null)}
      />
    );
  const gone = papers ? of.ids.length - papers.length : 0;
  return (
    <Dialog title={`References: ${of.name}`} className="referencesDialog" onClose={onClose}>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : !papers ? (
        <p className="hint" role="status">
          <span className="spinner" aria-hidden /> Loading the papers…
        </p>
      ) : !papers.length ? (
        <p className="hint">These papers are no longer in your library.</p>
      ) : (
        <>
          {gone > 0 && <p className="hint">{gone === 1 ? "1 paper is" : `${gone} papers are`} no longer in your library, so left out.</p>}
          <ReferenceList name={of.name} papers={papers} inOrder={of.inOrder} onEdit={(id) => setEditing(papers.find((paper) => paper.id === id) ?? null)} />
        </>
      )}
    </Dialog>
  );
}
