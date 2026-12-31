"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import type { Folder, NotebookSummary } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { relativeDay } from "@/lib/format";
import { notebooks } from "@/lib/notebook-store";
import { useOnReturn } from "@/lib/use-on-return";

import { NOTEBOOK_DRAG, notebooksIn, useNotebookMenu } from "./folder-notebooks";
import { ArrowRight, ChevronDown, FolderIcon, NotebookIcon, Plus, Search } from "./icons";
import { Menu } from "./menu";
import { useDrop, type Drops } from "./paper-list";

/** The way back from a notebook that is opened here. */
const BACK = `?${new URLSearchParams({ back: "view=notebooks" })}`;

interface Group {
  /** The outermost folder that they are under, or null for those in no folder. */
  folder: Folder | null;
  list: NotebookSummary[];
}

/** The notebooks by the research they belong to, in the order of the sidebar. Those in no folder are last. */
export function byResearch(all: NotebookSummary[], folders: Folder[]): Group[] {
  const groups = new Map<string | null, Group>();
  for (const each of all) {
    const folder = folderPath(folders, each.folder_id)[0] ?? null;
    const group = groups.get(folder?.id ?? null) ?? { folder, list: [] };
    group.list.push(each);
    groups.set(folder?.id ?? null, group);
  }
  return [...groups.values()].sort((a, b) => Number(!a.folder) - Number(!b.folder) || (a.folder?.name ?? "").localeCompare(b.folder?.name ?? ""));
}

/** Every notebook, under Write in the sidebar: to go on with one, find one, or start one where it belongs. */
export function NotebooksHome({
  folders,
  options,
  query,
  onQuery,
  loaded,
  error,
  onError,
  onNew,
  onFolder,
  takesIn,
}: {
  folders: Folder[];
  options: Array<{ folder: Folder; depth: number }>;
  query: string;
  onQuery: (query: string) => void;
  loaded: boolean;
  error: string | null;
  onError: (message: string | null) => void;
  onNew: (folderId: string | null) => void;
  onFolder: (id: string) => void;
  takesIn: (folderId: string | null) => Drops;
}) {
  const all = notebooks.use();
  const [grouped, setGrouped] = useState(true);
  const { menu, name, dialogs } = useNotebookMenu(onError);
  useOnReturn(() => void notebooks.refresh().catch(() => undefined));

  const searching = !!query.trim();
  const shown = useMemo(() => notebooksIn(all ?? [], null, query), [all, query]);
  // As the server lists them: the one written in last comes first.
  const latest = searching ? undefined : shown[0];
  const groups = useMemo(() => (grouped ? byResearch(shown, folders) : [{ folder: null, list: shown }]), [grouped, shown, folders]);
  const pathOf = (id: string | null) => folderPath(folders, id).map((folder) => folder.name);

  const cards = (list: NotebookSummary[], underResearch: boolean) => (
    <ul className="notebookCards">
      {list.map((each) => {
        // Its research is the heading already.
        const place = pathOf(each.folder_id).slice(underResearch ? 1 : 0);
        return (
          <li key={each.id} className="notebookCard" onDragStart={(event) => event.dataTransfer.setData(NOTEBOOK_DRAG, each.id)}>
            <header>
              <NotebookIcon />
              {name(each, BACK)}
              {menu(each)}
            </header>
            <p className="notebookExcerpt">{each.excerpt || "Nothing written yet."}</p>
            <footer>
              {place.length > 0 && (
                <span className="cardFolder">
                  <FolderIcon /> <span>{place.join(" / ")}</span>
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
      <header className="pageHeader">
        <h1 id="library-heading">Notebooks {all && <span className="headingCount">{shown.length}</span>}</h1>
        <span className="headerSpacer" />
        <Menu
          label="New notebook"
          buttonClassName="button primary"
          align="end"
          button={
            <>
              <Plus /> New notebook <ChevronDown />
            </>
          }
          items={[
            { key: "none", label: "In no folder", hint: "Move it to one whenever you like", icon: <NotebookIcon />, onSelect: () => onNew(null) },
            ...(options.length ? (["divider"] as const) : []),
            ...options.map(({ folder, depth }) => ({ key: folder.id, label: `${"\u2003".repeat(depth)}${folder.name}`, icon: <FolderIcon />, onSelect: () => onNew(folder.id) })),
          ]}
        />
      </header>
      {error && (
        <p className="error notebooksError" role="alert">
          {error}{" "}
          <button type="button" className="textButton" onClick={() => onError(null)}>
            Dismiss
          </button>
        </p>
      )}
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
          <button type="button" className="button" onClick={() => onNew(null)}>
            <NotebookIcon /> Start a notebook
          </button>
        </div>
      ) : (
        <>
          {latest && (
            <Link className="resumeCard ofNotebook" href={`/notebooks/${latest.id}${BACK}`}>
              <span className="resumeIcon" aria-hidden>
                <NotebookIcon />
              </span>
              <span className="resumeText">
                <span className="resumeLabel">Continue writing</span>
                <span className="resumeTitle">{latest.title || "Untitled notebook"}</span>
                <span className="resumeMeta">{[...(latest.folder_id ? [pathOf(latest.folder_id).join(" / ")] : []), `changed ${relativeDay(latest.updated_at)}`].join(" · ")}</span>
              </span>
              <span className="resumeAction">
                Open <ArrowRight />
              </span>
            </Link>
          )}
          <div className="listToolbar">
            <label className="searchField">
              <Search />
              <span className="visuallyHidden">Search notebooks</span>
              <input type="search" placeholder="Search titles and what they begin with" value={query} onChange={(event) => onQuery(event.target.value)} />
            </label>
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
                {cards(list, !!folder)}
              </NotebookGroup>
            ) : (
              <section key="all" className="notebookGroup" aria-label="Notebooks, the last changed first">
                {cards(list, false)}
              </section>
            ),
          )}
        </>
      )}
      {dialogs}
    </>
  );
}

/** One research and its notebooks. A notebook that is dropped on it moves there. */
function NotebookGroup({ folder, count, takes, onFolder, onNew, children }: { folder: Folder | null; count: number; takes: Drops; onFolder: (id: string) => void; onNew: () => void; children: React.ReactNode }) {
  const drop = useDrop(takes);
  const name = folder?.name ?? "In no folder";
  return (
    <section className={`notebookGroup ${drop.over ? "dropTarget" : ""}`} aria-label={name} {...drop.handlers}>
      <header>
        <h2>
          {folder ? (
            <button type="button" title="Open this folder" onClick={() => onFolder(folder.id)}>
              <FolderIcon /> {name}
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
