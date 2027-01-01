"use client";

import { useRef, useState } from "react";

import { client, type Folder } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { moveChoices, type Spot } from "@/lib/move-choices";
import { folders as folderStore } from "@/lib/notebook-store";

import { Dialog } from "./dialog";
import { ChevronDown, ChevronRight, FolderIcon, PeopleIcon, Plus, Search, Stack, Tray } from "./icons";

/** A workspace of one's own, one for a team, or a folder in either. */
export const PlaceIcon = ({ folder }: { folder: Folder }) => (folder.parent_id ? <FolderIcon /> : folder.team_id ? <PeopleIcon /> : <Stack />);

/**
 * Where something goes: to a folder of the workspace it is in, or out of that to another workspace.
 * One click moves it. A folder or workspace that is not there yet is made on the way.
 */
export function MoveDialog({
  what,
  from,
  mixed = false,
  folders,
  kind = "item",
  onMove,
  onClose,
}: {
  /** What is moved, such as "3 papers". */
  what: string;
  /** The folder it is in, or null. */
  from: string | null;
  /** Not all of it is right there, but in folders of that workspace. */
  mixed?: boolean;
  folders: Folder[];
  /** A folder can't go in itself, and in no workspace it is one. A copy goes only to other workspaces. */
  kind?: "item" | "copy" | { folder: string };
  onMove: (folderId: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<string[]>([]);
  const [making, setMaking] = useState<"folder" | "workspace" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const copying = kind === "copy";
  const moved = typeof kind === "object" ? kind.folder : null;
  const workspace = folderPath(folders, from)[0];
  const { here, elsewhere } = moveChoices(folders, from, query, moved);
  const searching = !!query.trim();

  const go = (folderId: string | null) => {
    onClose();
    onMove(folderId);
  };
  async function make(name: string) {
    setError(null);
    try {
      const made = await client.createFolder(name, making === "folder" ? (workspace?.id ?? null) : null);
      folderStore.set((all) => [...(all ?? []), made]);
      go(made.id);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }
  const row = ({ folder, depth, path }: Spot, hint?: string) => {
    const now = folder.id === from && !copying && !mixed;
    return (
      <button key={folder.id} type="button" className="moveTo" style={{ paddingLeft: 8 + (searching ? 0 : depth * 18) }} disabled={now} onClick={() => go(folder.id)}>
        <PlaceIcon folder={folder} />
        <span>
          <span title={folder.name}>{folder.name}</span>
          {(searching ? path : hint) && <small>{searching ? path : hint}</small>}
        </span>
        {now && <em>It is here now</em>}
      </button>
    );
  };
  const maker = (which: "folder" | "workspace") =>
    making === which ? (
      <form
        className="moveNew"
        onSubmit={(event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get("name")).trim();
          if (name) void make(name);
        }}
      >
        <input name="name" autoFocus required maxLength={120} aria-label={`Name of the new ${which}`} placeholder={`Name of the new ${which}`} />
        <button className="button small primary">{copying ? "Create and add" : "Create and move"}</button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    ) : (
      <button type="button" className="moveTo" onClick={() => (setError(null), setMaking(which))}>
        <Plus />
        <span>New {which}…</span>
      </button>
    );

  return (
    <Dialog title={copying ? "Also add to another workspace" : `Move ${what}`} className="moveDialog" onClose={onClose}>
      <label className="searchField">
        <Search />
        <span className="visuallyHidden">Find a folder or workspace</span>
        <input
          type="search"
          autoFocus
          placeholder="Find a folder or workspace"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !searching) return;
            event.preventDefault();
            body.current?.querySelector<HTMLButtonElement>(".moveTo:not(:disabled)")?.click();
          }}
        />
      </label>
      <div
        ref={body}
        className="moveChoices"
        onKeyDown={(event) => {
          if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.target instanceof HTMLInputElement) return;
          event.preventDefault();
          const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".moveTo:not(:disabled)")];
          all[all.indexOf(event.target as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
        }}
      >
        {workspace && !copying && (here.length > 0 || !searching) && (
          <section aria-labelledby="move-folder">
            <h3 id="move-folder">To a folder in this workspace</h3>
            <p>It stays in {workspace.name}.</p>
            {here.map((spot) => row(spot, spot.depth ? undefined : "Not in a folder"))}
            {!searching && maker("folder")}
          </section>
        )}
        {(elsewhere.length > 0 || !searching) && (
          <section aria-labelledby="move-workspace">
            <h3 id="move-workspace">{workspace ? "To another workspace" : "To a workspace"}</h3>
            <p>
              {copying
                ? "A copy with notes of its own. This one stays as it is."
                : workspace
                  ? `It leaves ${workspace.name}, and takes its notes along.`
                  : "It is in no workspace now."}
            </p>
            {elsewhere.map((spots) => {
              const [first, ...inner] = spots;
              if (searching) return spots.map((spot) => row(spot));
              const open = opened.includes(first.folder.id);
              return (
                <div key={first.folder.id} className="moveWorkspace">
                  <div>
                    {row(first, first.folder.team_id ? "Team workspace. Only you see it until you share it" : undefined)}
                    {inner.length > 0 && (
                      <button
                        type="button"
                        className="iconButton small"
                        aria-expanded={open}
                        aria-label={`Folders in ${first.folder.name}`}
                        title={`Pick a folder in ${first.folder.name}`}
                        onClick={() => setOpened(open ? opened.filter((id) => id !== first.folder.id) : [...opened, first.folder.id])}
                      >
                        {open ? <ChevronDown /> : <ChevronRight />}
                      </button>
                    )}
                  </div>
                  {open && inner.map((spot) => row(spot))}
                </div>
              );
            })}
            {!searching && !moved && maker("workspace")}
            {!searching && !copying && from && (
              <button type="button" className="moveTo" onClick={() => go(null)}>
                {moved ? <Stack /> : <Tray />}
                <span>
                  <span>{moved ? "Make it a workspace of its own" : "Unfiled"}</span>
                  {!moved && <small>In no workspace</small>}
                </span>
              </button>
            )}
          </section>
        )}
        {searching && !here.length && !elsewhere.length && <p className="hint">No folder or workspace is called that.</p>}
      </div>
    </Dialog>
  );
}
