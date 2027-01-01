"use client";

import { useEffect, useRef, useState } from "react";

import type { Folder } from "@/lib/api";
import { LIBRARY_TABS, type LibraryTab } from "@/lib/library-view";
import { folderQuestion } from "@/lib/research-topic";

import { Dialog } from "./dialog";
import { ChevronUp, Pencil, PeoplePlus, Plus, Search, Trash, Tray } from "./icons";
import { Menu } from "./menu";
import { PlaceIcon } from "./move-dialog";
import { useDrop, type Drops } from "./paper-list";
import { commandKey } from "./tab-switcher";

/** The open workspace, at the foot of the sidebar, and the way to another one: one's own, or one for a team. */
export function WorkspaceSwitcher({
  workspaces,
  current,
  name,
  hasUnfiled,
  canTeam,
  takesIn,
  onOpen,
  onNew,
  onNewTeam,
  onPeople,
  onEdit,
  onDelete,
}: {
  workspaces: Folder[];
  /** Null for what is in none. */
  current: string | null;
  name: string;
  /** Something is in no workspace. */
  hasUnfiled: boolean;
  /** False where there can be no teams. */
  canTeam: boolean;
  /** What can be dropped on a workspace, to move it there. */
  takesIn: (id: string | null) => Drops;
  onOpen: (id: string | null) => void;
  onNew: () => void;
  onNewTeam: () => void;
  /** Who is in the team of the open one. */
  onPeople: (teamId: string) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [carrying, setCarrying] = useState(false);
  const sorted = [...workspaces].sort((a, b) => a.name.localeCompare(b.name));
  const own = sorted.filter((folder) => !folder.team_id);
  const teams = sorted.filter((folder) => folder.team_id);
  const open = workspaces.find(({ id }) => id === current);
  const item = (folder: Folder) => ({ key: folder.id, label: folder.name, icon: <PlaceIcon folder={folder} />, checked: folder.id === current, onSelect: () => onOpen(folder.id) });
  const loose = hasUnfiled || !current;
  const others = [...own, ...teams].filter(({ id }) => id !== current);
  return (
    <div
      className="workspaceSwitcher"
      data-tour="workspaces"
      onDragEnter={(event) => Object.keys(takesIn(null)).some((kind) => event.dataTransfer.types.includes(kind)) && setCarrying(true)}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setCarrying(false)}
      onDrop={() => setCarrying(false)}
    >
      <Menu
        label={`${open?.team_id ? "Team workspace" : "Workspace"}: ${name}. Change workspace`}
        title={name}
        buttonClassName="workspaceButton"
        button={
          <>
            <span>
              <small>{open?.team_id ? "Team workspace" : "Workspace"}</small>
              <strong>{name}</strong>
            </span>
            <ChevronUp />
          </>
        }
        items={[
          // With only workspaces of one's own there is nothing to tell apart.
          ...(teams.length ? [{ heading: "Personal" }] : []),
          ...own.map(item),
          ...(loose ? [{ key: "unfiled", label: current ? "Unfiled" : name, hint: "What is in no workspace", icon: <Tray />, checked: !current, onSelect: () => onOpen(null) }] : []),
          ...(teams.length ? ["divider" as const, { heading: "Team" }, ...teams.map(item)] : []),
          "divider",
          { key: "new", label: "New workspace", icon: <Plus />, onSelect: onNew },
          ...(canTeam ? [{ key: "newTeam", label: "New team workspace", icon: <PeoplePlus />, onSelect: onNewTeam }] : []),
          ...(open?.team_id
            ? [{ key: "people", label: "People and settings", icon: <Pencil />, onSelect: () => onPeople(open.team_id!) }]
            : open
              ? [
                  { key: "edit", label: "Edit workspace", icon: <Pencil />, onSelect: onEdit },
                  { key: "delete", label: "Delete workspace", icon: <Trash />, danger: true, onSelect: onDelete },
                ]
              : []),
        ]}
      />
      {carrying && (
        <ul className="workspaceDrops" aria-label="Move to another workspace">
          <li className="menuHeading">{others.length ? "Drop on another workspace" : "There is no other workspace yet"}</li>
          {others.map((folder) => (
            <WorkspaceDrop key={folder.id} icon={<PlaceIcon folder={folder} />} name={folder.name} takes={takesIn(folder.id)} />
          ))}
          {current && <WorkspaceDrop icon={<Tray />} name="Unfiled" takes={takesIn(null)} />}
        </ul>
      )}
    </div>
  );
}

function WorkspaceDrop({ icon, name, takes }: { icon: React.ReactNode; name: string; takes: Drops }) {
  const drop = useDrop(takes);
  return (
    <li className={drop.over ? "dropTarget" : ""} {...drop.handlers}>
      {icon}
      <span>{name}</span>
    </li>
  );
}

/** What the open workspace or folder is to answer. A folder without one goes by that of the workspace. */
export function QuestionBar({ folder, folders, onEdit }: { folder: Folder; folders: Folder[]; onEdit: () => void }) {
  const question = folderQuestion(folders, folder.id);
  // Someone who turned the question off is not asked again; the folder's menu still has it.
  if (!question && folder.topic === "") return null;
  const own = question?.folder ?? folder;
  if (!question)
    return (
      <button type="button" className="questionCard empty" onClick={onEdit}>
        <Plus /> Add a research question
      </button>
    );
  return (
    <div className="questionCard" role="note" aria-label="Research question">
      <div>
        <span>{own.parent_id || own.id === folder.id ? "Research question" : "Workspace research question"}</span>
        <p>{question.text}</p>
      </div>
      <button type="button" className="iconButton" aria-label="Change the research question" title="Change" onClick={onEdit}>
        <Pencil />
      </button>
    </div>
  );
}

/** The tour points at these by name. */
const TAB_TOUR: Partial<Record<LibraryTab, string>> = { notebooks: "write", reviews: "literature-review" };

/** The tabs of a workspace or folder, and the search in it. */
export function PlaceTabs({ tab, onTab, search }: { tab: LibraryTab | null; onTab: (tab: LibraryTab) => void; search?: React.ReactNode }) {
  return (
    <div className="placeBar">
      <nav className="placeTabs" aria-label="In this workspace">
        {(Object.keys(LIBRARY_TABS) as LibraryTab[]).map((key) => (
          <button key={key} type="button" data-tour={TAB_TOUR[key]} aria-current={tab === key ? "page" : undefined} onClick={() => onTab(key)}>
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

/** The name of a workspace and what it is to answer, in one place. */
export function EditWorkspaceDialog({ folder, onSave, onClose }: { folder: Folder; onSave: (name: string, question: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(folder.name);
  const [question, setQuestion] = useState(folder.topic ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="Edit workspace" className="folderDialog" onClose={onClose}>
      <form
        className="detailsForm"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!name.trim() || saving) return;
          setSaving(true);
          setError(null);
          try {
            await onSave(name.trim(), question.trim());
            onClose();
          } catch (caught) {
            setError((caught as Error).message);
            setSaving(false);
          }
        }}
      >
        <label className="wide">
          Name
          <input autoFocus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="wide">
          Research question
          <textarea rows={3} value={question} maxLength={300} placeholder="What you want to find out with its papers" onChange={(event) => setQuestion(event.target.value)} />
        </label>
        {error && (
          <p className="error wide" role="alert">
            {error}
          </p>
        )}
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={saving || !name.trim()}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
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
