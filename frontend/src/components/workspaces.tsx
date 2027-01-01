"use client";

import { useEffect, useRef, useState } from "react";

import type { Folder } from "@/lib/api";
import { LIBRARY_TABS, type LibraryTab } from "@/lib/library-view";
import { folderQuestion } from "@/lib/research-topic";

import { Dialog } from "./dialog";
import { ChevronDown, Pencil, Plus, Search, Stack, Trash, Tray } from "./icons";
import { Menu } from "./menu";
import { commandKey } from "./tab-switcher";

/** The open workspace, over everything that is in it, and the way to another one. */
export function WorkspaceSwitcher({
  workspaces,
  current,
  name,
  hasUnfiled,
  onOpen,
  onNew,
  onRename,
  onDelete,
}: {
  workspaces: Folder[];
  /** Null for what is in none. */
  current: string | null;
  name: string;
  /** Something is in no workspace. */
  hasUnfiled: boolean;
  onOpen: (id: string | null) => void;
  onNew: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="workspaceSwitcher" data-tour="workspaces">
      <Menu
        label={`Workspace: ${name}. Change workspace`}
        title={name}
        buttonClassName="workspaceButton"
        button={
          <>
            {current ? <Stack /> : <Tray />}
            <span>
              <small>Workspace</small>
              <strong>{name}</strong>
            </span>
            <ChevronDown />
          </>
        }
        items={[
          ...workspaces.map((folder) => ({ key: folder.id, label: folder.name, checked: folder.id === current, onSelect: () => onOpen(folder.id) })),
          ...(hasUnfiled || !current ? [{ key: "unfiled", label: current ? "Unfiled" : name, hint: "What is in no workspace", checked: !current, onSelect: () => onOpen(null) }] : []),
          "divider",
          { key: "new", label: "New workspace…", icon: <Plus />, onSelect: onNew },
          ...(current
            ? [
                { key: "rename", label: "Rename workspace", icon: <Pencil />, onSelect: onRename },
                { key: "delete", label: "Delete workspace…", icon: <Trash />, danger: true, onSelect: onDelete },
              ]
            : []),
        ]}
      />
    </div>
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
