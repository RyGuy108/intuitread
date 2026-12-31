"use client";

import { useMemo } from "react";

import type { NotebookSummary } from "@/lib/api";

import { Columns, Plus } from "./icons";

/** Every notebook, by folder, beside the writing. */
export function NotebookExplorer({
  notebooks,
  place,
  shown,
  onOpen,
  onNew,
}: {
  notebooks: NotebookSummary[];
  /** The folder of a notebook, in words. */
  place: (folderId: string | null) => string;
  /** Those in view. */
  shown: string[];
  onOpen: (id: string, beside: boolean) => void;
  onNew: () => void;
}) {
  const groups = useMemo(() => {
    const byPlace = new Map<string, NotebookSummary[]>();
    for (const each of notebooks) {
      const at = place(each.folder_id);
      byPlace.set(at, [...(byPlace.get(at) ?? []), each]);
    }
    // By name, so that a notebook doesn't move while it is written in.
    const name = (each: NotebookSummary) => each.title || "Untitled notebook";
    return [...byPlace].sort(([a], [b]) => a.localeCompare(b)).map(([at, all]) => [at, all.sort((a, b) => name(a).localeCompare(name(b), undefined, { numeric: true }))] as const);
  }, [notebooks, place]);
  return (
    <nav className="nbExplorer" aria-label="All notebooks">
      <header>
        <h2>Notebooks</h2>
        <button type="button" className="iconButton small" aria-label="New notebook" title="New notebook" onClick={onNew}>
          <Plus />
        </button>
      </header>
      {groups.map(([at, all]) => (
        <section key={at} aria-label={at || "In no folder"}>
          {at && <h3>{at}</h3>}
          <ul>
            {all.map((each) => (
              <li key={each.id} className={shown.includes(each.id) ? "shown" : ""}>
                <button type="button" aria-current={shown.includes(each.id) ? "true" : undefined} onClick={(event) => onOpen(each.id, event.metaKey || event.ctrlKey)}>
                  {each.title || "Untitled notebook"}
                </button>
                {!shown.includes(each.id) && (
                  <button type="button" className="iconButton small" aria-label={`Open ${each.title || "this notebook"} beside the other`} title="Open beside" onClick={() => onOpen(each.id, true)}>
                    <Columns />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
