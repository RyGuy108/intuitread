"use client";

import { useEffect, useRef, useState } from "react";

import type { Folder } from "@/lib/api";
import { LIBRARY_TABS, type LibraryTab, type Workspace } from "@/lib/library-view";
import { folderQuestion } from "@/lib/research-topic";

import { Dialog } from "./dialog";
import { Plus, Search, Stack } from "./icons";
import { useDrop, type Drops } from "./paper-list";
import { commandKey } from "./tab-switcher";

/** The workspaces, first in the sidebar: the outermost folders. */
export function WorkspaceList({
  folders,
  current,
  onOpen,
  onNew,
  takesIn,
}: {
  folders: Folder[];
  current: Workspace;
  onOpen: (id: string) => void;
  onNew: () => void;
  takesIn: (folderId: string | null) => Drops;
}) {
  const workspaces = folders.filter((folder) => !folder.parent_id).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="workspaces" aria-labelledby="workspaces-heading">
      <div className="sectionHead">
        <h2 id="workspaces-heading">Workspaces</h2>
        <button type="button" className="iconButton" onClick={onNew} aria-label="New workspace" title="New workspace">
          <Plus />
        </button>
      </div>
      <ul className="navList">
        {workspaces.map((folder) => (
          <WorkspaceRow key={folder.id} name={folder.name} current={current === folder.id} takes={takesIn(folder.id)} onOpen={() => onOpen(folder.id)} />
        ))}
      </ul>
      {!workspaces.length && <p className="sidebarHint">Make one for each project, to keep its papers, notebooks and open tabs together.</p>}
    </section>
  );
}

function WorkspaceRow({ name, current, takes, onOpen }: { name: string; current: boolean; takes?: Drops; onOpen: () => void }) {
  const drop = useDrop(takes);
  return (
    <li>
      <button type="button" className={`${current ? "active" : ""} ${drop.over ? "dropTarget" : ""}`} aria-current={current ? "true" : undefined} title={name} onClick={onOpen} {...drop.handlers}>
        <Stack />
        <span className="navLabel">{name}</span>
      </button>
    </li>
  );
}

/** What the open workspace or folder is to answer. A folder without one goes by that of the workspace. */
export function QuestionBar({ folder, folders, onEdit }: { folder: Folder; folders: Folder[]; onEdit: () => void }) {
  const question = folderQuestion(folders, folder.id);
  // Someone who turned the question off is not asked again; the folder's menu still has it.
  if (!question && folder.topic === "") return null;
  const own = question?.folder ?? folder;
  return (
    <div className="questionBar" role="note" aria-label="Research question">
      <span>{own.parent_id || own.id === folder.id ? "Research question" : "Workspace research question"}</span>
      {question && <p>{question.text}</p>}
      <button type="button" className="textButton quiet" onClick={onEdit}>
        {question ? "Change" : "Add"}
      </button>
    </div>
  );
}

/** The tabs of a workspace or folder, and the search in it. */
export function PlaceTabs({ tab, onTab, search }: { tab: LibraryTab; onTab: (tab: LibraryTab) => void; search: React.ReactNode }) {
  return (
    <div className="placeBar">
      <nav className="placeTabs" aria-label="In this workspace">
        {(Object.keys(LIBRARY_TABS) as LibraryTab[]).map((key) => (
          <button key={key} type="button" aria-current={tab === key ? "page" : undefined} onClick={() => onTab(key)}>
            {LIBRARY_TABS[key]}
          </button>
        ))}
      </nav>
      {search}
    </div>
  );
}

/** The search in what is open, which Ctrl+K goes to. */
export function SearchField({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [keys, setKeys] = useState("");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the keyboard is only known in the browser
    setKeys(`${commandKey()}K`);
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "k") return;
      if (document.querySelector("[role=dialog]")) return;
      event.preventDefault();
      field.current?.focus();
      field.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="searchField">
      <Search />
      <span className="visuallyHidden">{label}</span>
      <input ref={field} type="search" placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} />
      {!value && <kbd aria-hidden>{keys}</kbd>}
    </label>
  );
}

/** Asked before a workspace goes, or a folder with others in it: they can't be put back. */
export function DeleteFolderDialog({ folder, inner, onDelete, onClose }: { folder: Folder; inner: number; onDelete: () => void; onClose: () => void }) {
  const kind = folder.parent_id ? "folder" : "workspace";
  return (
    <Dialog title={`Delete this ${kind}?`} className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        “{folder.name}”{inner > 0 && ` and the ${inner === 1 ? "folder" : `${inner} folders`} in it`} will be gone. Nothing in {inner > 0 ? "them" : "it"} is deleted: papers, notebooks, websites and
        reviews move {folder.parent_id ? "up a level" : "to Unfiled"}.
      </p>
      <div className="detailsActions wide">
        <button type="button" className="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="button danger" autoFocus onClick={onDelete}>
          Delete {kind}
        </button>
      </div>
    </Dialog>
  );
}
