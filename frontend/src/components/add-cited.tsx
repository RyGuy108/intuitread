"use client";

import { useState } from "react";

import { client, type CheckedPaper } from "@/lib/api";
import { refreshPaperTitles } from "@/lib/paper-titles";

type State =
  | { kind: "idle" }
  | { kind: "busy"; doing: string }
  | { kind: "closed"; record: CheckedPaper }
  | { kind: "missing" }
  | { kind: "error"; message: string };

/** Find the work that an entry of a reference list names in the paper databases, and add it. */
export function AddCited({
  reference,
  folderId = null,
  onAdded,
}: {
  reference: string;
  folderId?: string | null;
  onAdded: (id: string) => void;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function add() {
    setState({ kind: "busy", doing: "Finding it…" });
    try {
      const record = await client.findReference(reference);
      if (!record) return setState({ kind: "missing" });
      if (!record.link) return setState({ kind: "closed", record });
      setState({ kind: "busy", doing: "Adding…" });
      const added = await client.importLink(record.link, folderId);
      void refreshPaperTitles();
      setState({ kind: "idle" });
      onAdded(added.id);
    } catch (caught) {
      setState({ kind: "error", message: (caught as Error).message });
    }
  }

  if (state.kind === "busy") {
    return (
      <span className="status" role="status">
        <span className="spinner" aria-hidden /> {state.doing}
      </span>
    );
  }
  if (state.kind === "missing") return <span className="hint">No paper database has a record of it.</span>;
  if (state.kind === "closed") {
    return (
      <span className="hint">
        No open copy to add.{" "}
        {state.record.url && (
          <a href={state.record.url} target="_blank" rel="noreferrer">
            Open its record
          </a>
        )}
      </span>
    );
  }
  return (
    <span className="addCited">
      <button type="button" className="button small" onClick={() => void add()}>
        {state.kind === "error" ? "Try again" : "Add"}
      </button>
      {state.kind === "error" && (
        <span className="error" role="alert">
          {state.message}
        </span>
      )}
    </span>
  );
}
