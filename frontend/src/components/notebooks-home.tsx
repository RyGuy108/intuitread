"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import type { Folder, NotebookSummary } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { relativeDay } from "@/lib/format";
import { holds, viewToQuery, type Place } from "@/lib/library-view";
import { notebooks } from "@/lib/notebook-store";
import { useOnReturn } from "@/lib/use-on-return";

import { NOTEBOOK_DRAG, notebooksIn, useNotebookMenu } from "./folder-notebooks";
import { ArrowRight, FolderIcon, NotebookIcon, Plus } from "./icons";
import { PlaceIcon } from "./move-dialog";
import { useDrop, type Drops } from "./paper-list";

interface Group {
  /** The folder that they are under, or null for those in no folder. */
  folder: Folder | null;
  list: NotebookSummary[];
}

/**
 * The notebooks by workspace or, within a folder, by the folders in it. Those in the open folder itself come first,
 * and those in no folder last.
 */
export function byFolder(all: NotebookSummary[], folders: Folder[], open: string | null): Group[] {
  const groups = new Map<string | null, Group>();
  for (const each of all) {
    const path = folderPath(folders, each.folder_id);
    const at = path.findIndex(({ id }) => id === open);
    const folder = path[at + 1] ?? path[at] ?? null;
    const group = groups.get(folder?.id ?? null) ?? { folder, list: [] };
    group.list.push(each);
    groups.set(folder?.id ?? null, group);
  }
  const rank = ({ folder }: Group) => (!folder ? 2 : folder.id === open ? 0 : 1);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || (a.folder?.name ?? "").localeCompare(b.folder?.name ?? ""));
}

/** The notebooks of a workspace or folder, or all of them: to go on with one, find one, or start one where it belongs. */
export function NotebooksHome({
  folders,
  place,
  query,
  loaded,
  onError,
  onNew,
  onFolder,
  onMove,
  takesIn,
}: {
  folders: Folder[];
  place: Place;
  query: string;
  loaded: boolean;
  onError: (message: string | null) => void;
  onNew: (folderId: string | null) => void;
  onFolder: (id: string) => void;
  onMove: (id: string, folderId: string | null) => void;
  takesIn: (folderId: string | null) => Drops;
}) {
  const every = notebooks.use();
  const open = place.kind === "folder" ? place.id : null;
  const all = useMemo(() => every?.filter((each) => holds(folders, place)(each.folder_id)) ?? null, [every, folders, place]);
  const [grouped, setGrouped] = useState(true);
  const { menu, name, dialogs } = useNotebookMenu(onError, onMove);
  useOnReturn(() => void notebooks.refresh().catch(() => undefined));
  /** The way back from a notebook that is opened here. */
  const back = `?${new URLSearchParams({ back: viewToQuery(place) })}`;

  const searching = !!query.trim();
  const shown = useMemo(() => notebooksIn(all ?? [], null, query), [all, query]);
  // As the server lists them: the one written in last comes first.
  const latest = searching ? undefined : shown[0];
  const groups = useMemo(() => (grouped ? byFolder(shown, folders, open) : [{ folder: null, list: shown }]), [grouped, shown, folders, open]);
  /** Its folders, without those that are known from where it is listed. */
  const pathOf = (id: string | null, under: string | null = open) => {
    const path = folderPath(folders, id);
    return path.slice(path.findIndex((folder) => folder.id === under) + 1).map((folder) => folder.name);
  };

  const cards = (list: NotebookSummary[], under = open) => (
    <ul className="notebookCards">
      {list.map((each) => {
        const path = pathOf(each.folder_id, under);
        return (
          <li key={each.id} className="notebookCard" onDragStart={(event) => event.dataTransfer.setData(NOTEBOOK_DRAG, each.id)}>
            <header>
              <NotebookIcon />
              {name(each, back)}
              {menu(each)}
            </header>
            <p className="notebookExcerpt">{each.excerpt || "Nothing written yet."}</p>
            <footer>
              {path.length > 0 && (
                <span className="cardFolder">
                  <FolderIcon /> <span>{path.join(" / ")}</span>
                </span>
              )}
              <span>{each.words === 1 ? "1 word" : `${each.words.toLocaleString("en-US")} words`}</span>
              <span>{relativeDay(each.updated_at)}</span>
            </footer>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      {!all ? (
        loaded ? (
          <div className="emptyState" role="alert">
            <h2>Couldn’t load your notebooks</h2>
            <p>Check your connection, then try again.</p>
            <button type="button" className="button" onClick={() => void notebooks.refresh().catch((caught: Error) => onError(caught.message))}>
              Try again
            </button>
          </div>
        ) : (
          <p className="emptyState small" role="status">
            Loading your notebooks…
          </p>
        )
      ) : !all.length ? (
        <div className="emptyState">
          <h2>Write with your notes beside you</h2>
          <p>
            Every highlight and margin note you make is within reach while you write. Drag one in, and it stays linked to its sentence in the paper. Keep a notebook for each
            chapter, course or project.
          </p>
          <button type="button" className="button" onClick={() => onNew(open)}>
            <NotebookIcon /> Start a notebook
          </button>
        </div>
      ) : (
        <>
          {latest && (
            <Link className="resumeCard ofNotebook" href={`/notebooks/${latest.id}${back}`}>
              <span className="resumeIcon" aria-hidden>
                <NotebookIcon />
              </span>
              <span className="resumeText">
                <span className="resumeLabel">Continue writing</span>
                <span className="resumeTitle">{latest.title || "Untitled notebook"}</span>
                <span className="resumeMeta">{[...(pathOf(latest.folder_id).length ? [pathOf(latest.folder_id).join(" / ")] : []), `changed ${relativeDay(latest.updated_at)}`].join(" · ")}</span>
              </span>
              <span className="resumeAction">
                Open <ArrowRight />
              </span>
            </Link>
          )}
          <div className="listToolbar">
            <button type="button" className="button" onClick={() => onNew(open)}>
              <Plus /> New notebook
            </button>
            <span className="headerSpacer" />
            <div className="layoutSwitch worded" role="group" aria-label="Order of the notebooks">
              <button type="button" aria-pressed={grouped} onClick={() => setGrouped(true)}>
                By folder
              </button>
              <button type="button" aria-pressed={!grouped} onClick={() => setGrouped(false)}>
                Last changed
              </button>
            </div>
          </div>
          {!shown.length && (
            <p className="emptyState small" role="status">
              No notebook matches “{query}”.
            </p>
          )}
          {groups.map(({ folder, list }) =>
            grouped ? (
              <NotebookGroup key={folder?.id ?? "none"} folder={folder} count={list.length} takes={takesIn(folder?.id ?? null)} onFolder={onFolder} onNew={() => onNew(folder?.id ?? null)}>
                {cards(list, folder?.id)}
              </NotebookGroup>
            ) : (
              <section key="all" className="notebookGroup" aria-label="Notebooks, the last changed first">
                {cards(list)}
              </section>
            ),
          )}
        </>
      )}
      {dialogs}
    </>
  );
}

/** One folder and its notebooks. A notebook that is dropped on it moves there. */
function NotebookGroup({ folder, count, takes, onFolder, onNew, children }: { folder: Folder | null; count: number; takes: Drops; onFolder: (id: string) => void; onNew: () => void; children: React.ReactNode }) {
  const drop = useDrop(takes);
  const name = folder?.name ?? "In no folder";
  return (
    <section className={`notebookGroup ${drop.over ? "dropTarget" : ""}`} aria-label={name} {...drop.handlers}>
      <header>
        <h2>
          {folder ? (
            <button type="button" title="Open this folder" onClick={() => onFolder(folder.id)}>
              {folder ? <PlaceIcon folder={folder} /> : <FolderIcon />} {name}
            </button>
          ) : (
            name
          )}
          <span className="headingCount">{count}</span>
        </h2>
        <button type="button" className="iconButton small" aria-label={folder ? `New notebook in ${name}` : "New notebook in no folder"} title={folder ? `New notebook in ${name}` : "New notebook in no folder"} onClick={onNew}>
          <Plus />
        </button>
      </header>
      {children}
    </section>
  );
}
