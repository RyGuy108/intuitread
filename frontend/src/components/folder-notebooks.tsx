"use client";

import Link from "next/link";
import { useState } from "react";

import { client, type NotebookSummary } from "@/lib/api";
import { laterComponent } from "@/lib/later";
import { changeNotebook, folders as folderStore, notebooks } from "@/lib/notebook-store";
import { useOnReturn } from "@/lib/use-on-return";
import { BLOCKED, canOpenWindows, openNotebookWindow } from "@/lib/windows";

import { Copy, FolderIcon, More, NotebookIcon, Pencil, Plus, PopOut, Trash } from "./icons";
import { Menu } from "./menu";
import { MoveDialog } from "./move-dialog";

// It comes with the whole editor, which the library does without.
const DeleteNotebookDialog = laterComponent(() => import("./notebook-editor").then((code) => code.DeleteNotebookDialog));

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
/** About a row of them, until the reader asks for the rest. */
const FIRST = 4;
/** What a notebook carries when it is dragged onto a folder. */
export const NOTEBOOK_DRAG = "text/x-notebook";

/**
 * The notebooks in these folders, or all of them for null, that a search leaves. Those in the first
 * folder come first, and otherwise they are in the order they were written in last.
 */
export function notebooksIn(all: NotebookSummary[], folderIds: Array<string | null> | null, query: string): NotebookSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const own = (each: NotebookSummary) => Number(each.folder_id === folderIds?.[0]);
  return all
    .filter((each) => !folderIds || folderIds.includes(each.folder_id))
    .filter((each) => words.every((word) => `${each.title} ${each.excerpt}`.toLowerCase().includes(word)))
    .sort((a, b) => (folderIds ? own(b) - own(a) : 0));
}

/** What can be done with a notebook from a list: its menu, its name while that is changed, and the questions that some of it asks. */
export function useNotebookMenu(onError: (message: string) => void, onMove: (id: string, folderId: string | null) => void) {
  const folders = folderStore.use() ?? [];
  const [renaming, setRenaming] = useState<string | null>(null);
  const [moving, setMoving] = useState<NotebookSummary | null>(null);
  const [removing, setRemoving] = useState<NotebookSummary | null>(null);
  const report = (caught: unknown) => onError((caught as Error).message);

  const menu = (each: NotebookSummary) => (
    <Menu
      label={`More for ${each.title || "this notebook"}`}
      buttonClassName="iconButton small"
      button={<More />}
      align="end"
      items={[
        ...(canOpenWindows()
          ? [{ label: "Open in its own window", hint: "To write beside a paper", icon: <PopOut />, onSelect: () => void (openNotebookWindow(each.id) || onError(BLOCKED)) }, "divider" as const]
          : []),
        { label: "Rename", icon: <Pencil />, onSelect: () => setRenaming(each.id) },
        { label: "Move…", hint: "To a folder, or to another workspace", icon: <FolderIcon />, onSelect: () => setMoving(each) },
        {
          label: "Duplicate",
          icon: <Copy />,
          onSelect: () => void client.duplicateNotebook(each.id).then((made) => notebooks.set((now) => [made, ...(now ?? [])]), report),
        },
        "divider",
        { label: "Delete", icon: <Trash />, danger: true, onSelect: () => setRemoving(each) },
      ]}
    />
  );
  /** Its name, which opens it, or a box to change that. */
  const name = (each: NotebookSummary, back = "") =>
    renaming === each.id ? (
      <input
        autoFocus
        className="inlineInput"
        aria-label="Notebook title"
        defaultValue={each.title}
        maxLength={300}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setRenaming(null);
        }}
        onBlur={(event) => {
          const title = event.target.value.trim();
          setRenaming(null);
          if (title !== each.title) client.updateNotebook(each.id, { title }).then(changeNotebook, report);
        }}
      />
    ) : (
      <Link href={`/notebooks/${each.id}${back}`} title={each.title || undefined}>
        {each.title || "Untitled notebook"}
      </Link>
    );
  const dialogs = (
    <>
      {moving && (
        <MoveDialog
          what={`“${moving.title || "Untitled notebook"}”`}
          from={moving.folder_id}
          folders={folders}
          onClose={() => setMoving(null)}
          onMove={(folderId) => onMove(moving.id, folderId)}
        />
      )}
      {removing && <DeleteNotebookDialog notebook={removing} onClose={() => setRemoving(null)} onDeleted={() => setRemoving(null)} />}
    </>
  );
  return { menu, name, dialogs };
}

/** The notebooks of the open folder, over its papers. */
export function FolderNotebooks({
  list,
  folderId,
  folderName,
  searching,
  onNew,
  onMove,
  onError,
}: {
  list: NotebookSummary[];
  /** The open folder. The others say which one they are in. */
  folderId: string | null;
  folderName: (id: string | null) => string;
  /** They are what a search found: all of them are shown. */
  searching: boolean;
  onNew: () => void;
  onMove: (id: string, folderId: string | null) => void;
  onError: (message: string) => void;
}) {
  const [all, setAll] = useState(false);
  const { menu, name, dialogs } = useNotebookMenu(onError, onMove);
  useOnReturn(() => void notebooks.refresh().catch(() => undefined));

  return (
    <section className="folderNotebooks" aria-labelledby="notebooks-heading">
      <header>
        <h2 id="notebooks-heading">
          Notebooks {list.length > 0 && <span className="headingCount">{list.length}</span>}
        </h2>
        {!searching && list.length > FIRST && (
          <button type="button" className="textButton" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${list.length}`}
          </button>
        )}
        {!searching && (
          <button type="button" className="button small" onClick={onNew}>
            <Plus /> New notebook
          </button>
        )}
      </header>
      {!list.length && <p className="hint">Write here with your highlights and notes beside you, each linked to its page.</p>}
      <ul className="nbTiles">
        {(all || searching ? list : list.slice(0, FIRST)).map((each) => (
          <li key={each.id} className="nbTile" onDragStart={(event) => event.dataTransfer.setData(NOTEBOOK_DRAG, each.id)}>
            <NotebookIcon />
            <div>
              {name(each)}
              <p>
                {each.folder_id !== folderId && <span>{folderName(each.folder_id)}</span>}
                <span>{DATE.format(new Date(each.updated_at))}</span>
              </p>
            </div>
            {menu(each)}
          </li>
        ))}
      </ul>
      {dialogs}
    </section>
  );
}
