"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import type { Folder, NotebookSummary, PaperSummary } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import type { LibraryItem } from "@/lib/library-items";
import { linkTitle, siteName } from "@/lib/web-links";

import { NOTEBOOK_DRAG } from "./folder-notebooks";
import { ChevronRight, DocIcon, FolderIcon, GlobeIcon, NotebookIcon } from "./icons";
import { MathText } from "./math-text";
import { DATE_FORMAT, PaperPreview, useDrop, type Drops, type RowActions } from "./paper-list";
import { LINK_DRAG, WebsitePreview, type LinkActions } from "./web-links";

type Chosen = { kind: "paper" | "notebook" | "website"; id: string } | null;

interface ColumnsProps {
  folders: Folder[];
  /** In the order they are shown in, without those that a filter hides. */
  items: LibraryItem[];
  /** All papers, to tell which of those a website links to are in the library. */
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
  linkActions: LinkActions;
}

/** Folders side by side, from the workspace to the open one, with what is in each. What is chosen is described at the end. */
export function LibraryColumns({ folders, items, papers, notebooks, folderId, onFolder, takesIn, folderName, options, canShare, actions, linkActions }: ColumnsProps) {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<Chosen>(null);
  const path = useMemo(() => folderPath(folders, folderId), [folders, folderId]);
  const item = chosen && chosen.kind !== "notebook" && items.find(({ id, kind }) => id === chosen.id && kind === chosen.kind);
  const paper = item && item.kind === "paper" && item.paper;
  const website = item && item.kind === "website" && item.link;
  const notebook = chosen?.kind === "notebook" && notebooks.find(({ id }) => id === chosen.id);
  const picked = paper || website || notebook || null;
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
      {(path.length ? path.map(({ id }) => id) : [null]).map((inside, depth) => {
        const inner = folders.filter((each) => inside && each.parent_id === inside).sort((a, b) => a.name.localeCompare(b.name));
        const books = notebooks.filter((each) => each.folder_id === inside);
        const own = items.filter((each) => (each.kind === "paper" ? each.paper : each.link).folder_id === inside);
        return (
          <div className="column" key={inside ?? "top"} role="group" aria-label={folderName(inside)}>
            {inner.map((folder) => (
              <FolderItem key={folder.id} folder={folder} open={path[depth + 1]?.id === folder.id} takes={takesIn(folder.id)} onOpen={() => (setChosen(null), onFolder(folder.id))} />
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
            {own.map((each) =>
              each.kind === "website" ? (
                <button
                  key={each.id}
                  type="button"
                  className="columnItem"
                  data-item="website"
                  aria-current={shown?.id === each.id || undefined}
                  title={linkTitle(each.link)}
                  draggable
                  onDragStart={(event) => event.dataTransfer.setData(LINK_DRAG, each.id)}
                  onClick={() => choose({ kind: "website", id: each.id }, inside)}
                  onDoubleClick={() => window.open(each.link.url, "_blank", "noopener,noreferrer")}
                >
                  <GlobeIcon />
                  <span className="columnName">
                    <span>{linkTitle(each.link)}</span>
                    <span className="columnBy">{siteName(each.link)}</span>
                  </span>
                </button>
              ) : (
                <button
                  key={each.paper.id}
                  type="button"
                  className="columnItem"
                  data-item="paper"
                  aria-current={shown?.id === each.paper.id || undefined}
                  title={each.paper.title}
                  draggable
                  onDragStart={(event) => actions.current?.drag(event, each.paper.id)}
                  onClick={() => choose({ kind: "paper", id: each.paper.id }, inside)}
                  onDoubleClick={() => router.push(`/papers/${each.paper.id}`)}
                >
                  <DocIcon />
                  <span className="columnName">
                    <span>
                      <MathText text={each.paper.title} />
                    </span>
                    {(each.paper.authors.length > 0 || each.paper.year) && <span className="columnBy">{authorsAndYear(each.paper.authors, each.paper.year)}</span>}
                  </span>
                </button>
              ),
            )}
            {!inner.length && !books.length && !own.length && <p className="hint">Nothing here yet.</p>}
          </div>
        );
      })}
      {shown &&
        (paper ? (
          <PaperPreview key={paper.id} paper={paper} folderName={folderName(paper.folder_id)} options={options} canShare={canShare} actions={actions} />
        ) : website ? (
          <WebsitePreview key={website.id} link={website} papers={papers} folderName={folderName(website.folder_id)} actions={linkActions} />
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
