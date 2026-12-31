"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import type { Folder, NotebookSummary, PaperSummary } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";

import { NOTEBOOK_DRAG } from "./folder-notebooks";
import { ChevronRight, DocIcon, FolderIcon, NotebookIcon } from "./icons";
import { MathText } from "./math-text";
import { DATE_FORMAT, PaperPreview, useDrop, type Drops, type RowActions } from "./paper-list";

type Chosen = { kind: "paper" | "notebook"; id: string } | null;

interface ColumnsProps {
  folders: Folder[];
  /** In the order they are shown in, without those that a filter hides. */
  papers: PaperSummary[];
  notebooks: NotebookSummary[];
  /** The open folder. */
  folderId: string | null;
  onFolder: (id: string | null) => void;
  takesIn: (folderId: string) => Drops;
  folderName: (id: string | null) => string;
  options: Array<{ folder: Folder; depth: number }>;
  canShare: boolean;
  actions: React.RefObject<RowActions | null>;
}

/** Folders side by side, from the outermost to the open one, with what is in each. What is chosen is described at the end. */
export function LibraryColumns({ folders, papers, notebooks, folderId, onFolder, takesIn, folderName, options, canShare, actions }: ColumnsProps) {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<Chosen>(null);
  const path = useMemo(() => folderPath(folders, folderId), [folders, folderId]);
  const paper = chosen?.kind === "paper" && papers.find(({ id }) => id === chosen.id);
  const notebook = chosen?.kind === "notebook" && notebooks.find(({ id }) => id === chosen.id);
  const picked = paper || notebook || null;
  // It is described while its folder is the open one, and forgotten once another is opened.
  const shown = picked && picked.folder_id === folderId ? picked : null;
  useEffect(() => {
    if (root.current) root.current.scrollLeft = root.current.scrollWidth;
  }, [folderId, shown?.id]);

  const choose = (next: NonNullable<Chosen>, inFolder: string | null) => {
    setChosen(next);
    if (inFolder !== folderId) onFolder(inFolder);
  };

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const at = (event.target as HTMLElement).closest<HTMLElement>(".columnItem");
    const column = at?.closest<HTMLElement>(".column");
    if (!at || !column) return;
    const itemsOf = (element: Element | null | undefined) => [...(element?.querySelectorAll<HTMLElement>(".columnItem") ?? [])];
    let to: HTMLElement | null | undefined = null;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const all = itemsOf(column);
      to = all[all.indexOf(at) + (event.key === "ArrowDown" ? 1 : -1)];
    } else if (event.key === "ArrowRight") {
      if (at.dataset.folder && at.getAttribute("aria-current") !== "true") at.click();
      else to = itemsOf(column.nextElementSibling)[0];
    } else if (event.key === "ArrowLeft") {
      to = column.previousElementSibling?.querySelector<HTMLElement>(".columnItem[aria-current=true]");
    } else return;
    event.preventDefault();
    to?.focus();
    // What is passed over with the keys is described, as with a click.
    if (to?.dataset.item) to.click();
  }

  return (
    <div className="columns" ref={root} role="group" aria-label="Folders and papers in columns" onKeyDown={onKeyDown}>
      {[null, ...path.map(({ id }) => id)].map((inside, depth) => {
        const inner = folders.filter((each) => each.parent_id === inside).sort((a, b) => a.name.localeCompare(b.name));
        const books = notebooks.filter((each) => each.folder_id === inside);
        const own = papers.filter((each) => each.folder_id === inside);
        return (
          <div className="column" key={inside ?? "top"} role="group" aria-label={inside ? folderName(inside) : "Library"}>
            {inner.map((folder) => (
              <FolderItem key={folder.id} folder={folder} open={path[depth]?.id === folder.id} takes={takesIn(folder.id)} onOpen={() => (setChosen(null), onFolder(folder.id))} />
            ))}
            {books.map((each) => (
              <button
                key={each.id}
                type="button"
                className="columnItem"
                data-item="notebook"
                aria-current={shown?.id === each.id || undefined}
                draggable
                onDragStart={(event) => event.dataTransfer.setData(NOTEBOOK_DRAG, each.id)}
                onClick={() => choose({ kind: "notebook", id: each.id }, inside)}
                onDoubleClick={() => router.push(`/notebooks/${each.id}`)}
              >
                <NotebookIcon />
                <span className="columnName">{each.title || "Untitled notebook"}</span>
              </button>
            ))}
            {own.map((each) => (
              <button
                key={each.id}
                type="button"
                className="columnItem"
                data-item="paper"
                aria-current={shown?.id === each.id || undefined}
                title={each.title}
                draggable
                onDragStart={(event) => actions.current?.drag(event, each.id)}
                onClick={() => choose({ kind: "paper", id: each.id }, inside)}
                onDoubleClick={() => router.push(`/papers/${each.id}`)}
              >
                <DocIcon />
                <span className="columnName">
                  <span>
                    <MathText text={each.title} />
                  </span>
                  {(each.authors.length > 0 || each.year) && <span className="columnBy">{authorsAndYear(each.authors, each.year)}</span>}
                </span>
              </button>
            ))}
            {!inner.length && !books.length && !own.length && <p className="hint">Nothing here yet.</p>}
          </div>
        );
      })}
      {shown &&
        (paper ? (
          <PaperPreview key={paper.id} paper={paper} folderName={folderName(paper.folder_id)} options={options} canShare={canShare} actions={actions} />
        ) : (
          notebook && (
            <div className="columnPreview">
              <Link className="paperTitle" href={`/notebooks/${notebook.id}`}>
                {notebook.title || "Untitled notebook"}
              </Link>
              {notebook.excerpt && <p>{notebook.excerpt}</p>}
              <dl>
                <dt>Folder</dt>
                <dd>{folderName(notebook.folder_id)}</dd>
                <dt>Changed</dt>
                <dd>{DATE_FORMAT.format(new Date(notebook.updated_at))}</dd>
              </dl>
              <div className="previewActions">
                <Link className="button primary" href={`/notebooks/${notebook.id}`}>
                  Open
                </Link>
              </div>
            </div>
          )
        ))}
    </div>
  );
}

function FolderItem({ folder, open, takes, onOpen }: { folder: Folder; open: boolean; takes: Drops; onOpen: () => void }) {
  const drop = useDrop(takes);
  return (
    <button type="button" data-folder={folder.id} className={`columnItem ${drop.over ? "dropTarget" : ""}`} aria-current={open || undefined} onClick={onOpen} {...drop.handlers}>
      <FolderIcon />
      <span className="columnName">{folder.name}</span>
      <ChevronRight />
    </button>
  );
}
