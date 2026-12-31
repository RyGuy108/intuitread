"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { client, type NotebookSummary } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { changeNotebook, folders as folderStore, notebooks, setCurrentNotebook, startNotebook } from "@/lib/notebook-store";
import { useOnReturn } from "@/lib/use-on-return";

import { BLOCKED, canOpenWindows, openNotebookWindow } from "@/lib/windows";

import { Copy, FolderIcon, More, Pencil, Plus, PopOut, Search, Trash } from "./icons";
import { Menu } from "./menu";
import { DeleteNotebookDialog, MoveDialog } from "./notebook-editor";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** Every notebook, the last one written in first. */
export function NotebooksHome() {
  const router = useRouter();
  const all = notebooks.use();
  const folders = folderStore.use();
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [moving, setMoving] = useState<NotebookSummary | null>(null);
  const [removing, setRemoving] = useState<NotebookSummary | null>(null);
  const report = (caught: unknown) => setError((caught as Error).message);
  useOnReturn(() => void notebooks.refresh().catch(() => undefined));

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (all ?? []).filter((each) => words.every((word) => `${each.title} ${each.excerpt}`.toLowerCase().includes(word)));
  }, [all, q]);
  const place = (id: string | null) =>
    folderPath(folders ?? [], id)
      .map((folder) => folder.name)
      .join(" / ");

  async function start() {
    setBusy(true);
    try {
      router.push(`/notebooks/${(await startNotebook("", null)).id}`);
    } catch (caught) {
      report(caught);
      setBusy(false);
    }
  }

  return (
    <div className="mapsPage">
      <header className="pageHeader">
        <h1 id="library-heading">Notebooks</h1>
        <button type="button" className="button primary" onClick={() => void start()} disabled={busy}>
          <Plus /> New notebook
        </button>
      </header>
      <div className="mapsBody">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {(all?.length ?? 0) > 5 && (
          <label className="searchField nbFind">
            <Search />
            <span className="visuallyHidden">Search notebooks</span>
            <input type="search" placeholder="Search notebooks" value={q} onChange={(event) => setQ(event.target.value)} />
          </label>
        )}
        {all && !all.length && (
          <div className="emptyPanel nbNone">
            <h2>Write with your notes beside you</h2>
            <p>
              A notebook keeps every highlight and margin note you have made within reach. Drag one into your writing, and it stays linked to its sentence in the paper. Keep one for each chapter, course or project.
            </p>
          </div>
        )}
        {all && !!all.length && !shown.length && <p className="hint">No notebook matches.</p>}
        <ul className="nbList">
          {shown.map((each) => (
            <li key={each.id}>
              {renaming === each.id ? (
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
                <Link href={`/notebooks/${each.id}`} onClick={() => setCurrentNotebook(each.id)}>
                  {each.title || "Untitled notebook"}
                </Link>
              )}
              {each.excerpt && <p>{each.excerpt}</p>}
              <p className="nbListMeta">
                {place(each.folder_id) && <span>{place(each.folder_id)}</span>}
                <span>{each.words.toLocaleString("en-US")} words</span>
                <span>Changed {DATE.format(new Date(each.updated_at))}</span>
              </p>
              <Menu
                label={`More for ${each.title || "this notebook"}`}
                buttonClassName="iconButton"
                button={<More />}
                align="end"
                items={[
                  ...(canOpenWindows()
                    ? [{ label: "Open in its own window", hint: "To write beside a paper", icon: <PopOut />, onSelect: () => void (openNotebookWindow(each.id) || setError(BLOCKED)) }, "divider" as const]
                    : []),
                  { label: "Rename", icon: <Pencil />, onSelect: () => setRenaming(each.id) },
                  { label: "Move to a folder", icon: <FolderIcon />, onSelect: () => setMoving(each) },
                  {
                    label: "Duplicate",
                    icon: <Copy />,
                    onSelect: () => void client.duplicateNotebook(each.id).then((made) => notebooks.set((now) => [made, ...(now ?? [])]), report),
                  },
                  "divider",
                  { label: "Delete", icon: <Trash />, danger: true, onSelect: () => setRemoving(each) },
                ]}
              />
            </li>
          ))}
        </ul>
      </div>
      {moving && (
        <MoveDialog
          folderId={moving.folder_id}
          onClose={() => setMoving(null)}
          onMove={(folder_id) => {
            client.updateNotebook(moving.id, { folder_id }).then(changeNotebook, report);
            setMoving(null);
          }}
        />
      )}
      {removing && <DeleteNotebookDialog notebook={removing} onClose={() => setRemoving(null)} onDeleted={() => setRemoving(null)} />}
    </div>
  );
}
