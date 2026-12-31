"use client";

import { useMemo, useState } from "react";

import type { Folder, NotebookSummary } from "@/lib/api";
import { byFolders } from "@/lib/open-list";

import { FolderHead } from "./folder-head";
import { Close, Columns, Plus } from "./icons";

/** The notebooks beside the writing, by folder: of the one in use first, then the rest of its research. */
export function NotebookExplorer({
  notebooks,
  folders,
  folderId,
  shown,
  onOpen,
  onNew,
  onHide,
}: {
  notebooks: NotebookSummary[];
  folders: Folder[];
  /** The folder of the notebook in use. */
  folderId: string | null;
  /** Those in view. */
  shown: string[];
  onOpen: (id: string, beside: boolean) => void;
  onNew: () => void;
  onHide: () => void;
}) {
  const [all, setAll] = useState(false);
  const { groups, more } = useMemo(() => {
    const entries = notebooks
      .map((each) => ({ id: each.id, title: each.title || "Untitled notebook", by: "", folderId: each.folder_id }))
      // By name, so that a notebook doesn't move while it is written in.
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    return byFolders(entries, folders, folderId, all);
  }, [notebooks, folders, folderId, all]);
  const research = groups[0]?.path[0]?.id;
  return (
    <nav className="nbExplorer" aria-label="Notebooks by folder">
      <header>
        <h2>Notebooks</h2>
        <button type="button" className="iconButton small" aria-label="New notebook" title="New notebook" onClick={onNew}>
          <Plus />
        </button>
        <button type="button" className="iconButton small" aria-label="Hide the list" title="Hide the list. Show it again from the menu of a notebook" onClick={onHide}>
          <Close />
        </button>
      </header>
      {groups.map(({ path, entries }) => (
        <section key={path.at(-1)?.id ?? ""} aria-label={path.at(-1)?.name ?? "In no folder"}>
          <FolderHead path={path} within={!!research && path[0]?.id === research} />
          <ul>
            {entries.map(({ id, title }) => (
              <li key={id} className={shown.includes(id) ? "shown" : ""}>
                <button type="button" aria-current={shown.includes(id) ? "true" : undefined} onClick={(event) => onOpen(id, event.metaKey || event.ctrlKey)}>
                  {title}
                </button>
                {!shown.includes(id) && (
                  <button type="button" className="iconButton small" aria-label={`Open ${title} beside the other`} title="Open beside" onClick={() => onOpen(id, true)}>
                    <Columns />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {(all || !!more) && (
        <button type="button" className="textButton quiet nbExplorerAll" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Only what is in no folder" : `All folders (${more} more)`}
        </button>
      )}
    </nav>
  );
}
