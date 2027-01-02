"use client";

import Link from "next/link";
import { useState } from "react";

import type { Folder, NotebookSummary, Paper } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";

import { ChevronRight, DocIcon, FolderIcon, FolderPlus, HomeIcon, NotebookIcon, Plus } from "./icons";
import { MathText } from "./math-text";
import { FOLDER_DRAG, useDrop, type Drops } from "./paper-list";

/** The workspace's first page. What is dropped on it is in no folder of the workspace. */
export function HomeLink({ open, takes, onOpen }: { open: boolean; takes?: Drops; onOpen: () => void }) {
  const drop = useDrop(takes);
  return (
    <div className="navList homeLink">
      <button
        type="button"
        className={`${open ? "active" : ""} ${drop.over ? "dropTarget" : ""}`}
        aria-current={open ? "page" : undefined}
        onClick={onOpen}
        {...drop.handlers}
      >
        <HomeIcon />
        <span className="navLabel">{drop.over ? "Out of its folder" : "Home"}</span>
      </button>
    </div>
  );
}

/** Over the folders. What is dropped on it is in the workspace, and in no folder of it. */
export function FoldersHead({ title, takes, onNew }: { title: string; takes?: Drops; onNew: () => void }) {
  const drop = useDrop(takes);
  return (
    <div className={`sectionHead foldersHead ${drop.over ? "dropTarget" : ""}`} {...drop.handlers}>
      <h2>{drop.over ? "Out of its folder" : title}</h2>
      <button className="iconButton" onClick={onNew} aria-label="New folder" title="New folder">
        <FolderPlus />
      </button>
    </div>
  );
}

interface FolderTreeProps {
  folders: Folder[];
  selected: string | null;
  onSelect: (id: string) => void;
  onNewSubfolder: (id: string) => void;
  /** What can be dropped on a folder. Without it nothing in the tree is moved by dragging. */
  takesIn?: (folderId: string) => Drops;
  /** The papers and notebooks in each folder. */
  contents: Map<string, Content[]>;
  /** The library's address, to come back to. */
  back?: string;
  /** Beside papers and notebooks: those in view, the folder they are in, and how another is opened there. */
  shown?: string[];
  around?: string | null;
  onItem?: (item: Content) => void;
}

/** More than this are seen by opening the folder. */
const MOST_IN_TREE = 12;

export function FolderTree({ parentId, ...tree }: FolderTreeProps & { parentId: string | null }) {
  const children = tree.folders.filter((f) => f.parent_id === parentId).sort((a, b) => a.name.localeCompare(b.name));
  if (!children.length) return null;
  return (
    <ul className="navList folderTree">
      {children.map((folder) => (
        <FolderBranch key={folder.id} folder={folder} {...tree} />
      ))}
    </ul>
  );
}

function FolderBranch({ folder, ...tree }: FolderTreeProps & { folder: Folder }) {
  const open = tree.selected === folder.id;
  const drop = useDrop(tree.takesIn?.(folder.id));
  const inner = tree.folders.some((each) => each.parent_id === folder.id);
  const within = tree.contents.get(folder.id) ?? [];
  const count = [folder.id, ...descendants(tree.folders, folder.id)].reduce((sum, id) => sum + (tree.contents.get(id)?.length ?? 0), 0);
  // The way to what is open is unfolded, until the reader folds it.
  const around = !open && folderPath(tree.folders, tree.selected ?? tree.around ?? null).some(({ id }) => id === folder.id);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const unfolded = chosen ?? around;
  const listed = within.filter(({ id }, at) => at < MOST_IN_TREE || tree.shown?.includes(id));
  return (
    <li className="folderRow">
      <button
        className={`${open ? "active" : ""} ${drop.over ? "dropTarget" : ""}`}
        aria-current={open ? "page" : undefined}
        draggable={!!tree.takesIn}
        onDragStart={(event) => event.dataTransfer.setData(FOLDER_DRAG, folder.id)}
        onClick={() => tree.onSelect(folder.id)}
        {...drop.handlers}
      >
        <FolderIcon />
        <span className="navLabel">{folder.name}</span>
        {count > 0 && <span className="count">{count}</span>}
      </button>
      <button type="button" className="iconButton small rowFold" aria-expanded={unfolded} aria-label={`What is in ${folder.name}`} onClick={() => setChosen(!unfolded)}>
        <ChevronRight />
      </button>
      <button className="iconButton small rowAdd" aria-label={`New folder inside ${folder.name}`} title="New folder inside" onClick={() => tree.onNewSubfolder(folder.id)}>
        <Plus />
      </button>
      {unfolded && (
        <>
          <FolderTree parentId={folder.id} {...tree} />
          {within.length > 0 ? (
            <ul className="treeItems" aria-label={`Papers and notebooks in ${folder.name}`}>
              {listed.map((item) => (
                <li key={item.id}>
                  <Link
                    href={tree.back === undefined ? item.href : `${item.href}?${new URLSearchParams({ back: tree.back })}`}
                    title={item.title}
                    className={item.notebook ? "ofNotebook" : ""}
                    aria-current={tree.shown?.includes(item.id) ? "page" : undefined}
                    onClick={(event) => {
                      if (!tree.onItem || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      tree.onItem(item);
                    }}
                  >
                    {item.notebook ? <NotebookIcon /> : <DocIcon />}
                    <span>
                      <MathText text={item.title} />
                    </span>
                  </Link>
                </li>
              ))}
              {listed.length < within.length && (
                <li>
                  <button type="button" onClick={() => !open && tree.onSelect(folder.id)}>
                    {within.length - listed.length} more
                  </button>
                </li>
              )}
            </ul>
          ) : (
            !inner && <p className="treeEmpty">Empty</p>
          )}
        </>
      )}
    </li>
  );
}

export interface Content {
  id: string;
  title: string;
  href: string;
  notebook: boolean;
}

/** By folder, what is right in it, by name. */
export function folderContents(papers: Array<Pick<Paper, "id" | "title" | "folder_id">>, written: NotebookSummary[]): Map<string, Content[]> {
  const found = new Map<string, Content[]>();
  const put = (folderId: string | null, content: Content) => {
    if (folderId) found.set(folderId, [...(found.get(folderId) ?? []), content]);
  };
  for (const { id, title, folder_id } of papers) put(folder_id, { id, title, href: `/papers/${id}`, notebook: false });
  for (const { id, title, folder_id } of written) put(folder_id, { id, title: title || "Untitled notebook", href: `/notebooks/${id}`, notebook: true });
  for (const list of found.values()) list.sort((a, b) => a.title.localeCompare(b.title));
  return found;
}

export function descendants(folders: Folder[], id: string): string[] {
  const direct = folders.filter((f) => f.parent_id === id).map((f) => f.id);
  return direct.flatMap((child) => [child, ...descendants(folders, child)]);
}

export function folderOptions(folders: Folder[], parentId: string | null = null, depth = 0) {
  return folders
    .filter((f) => f.parent_id === parentId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((folder): Array<{ folder: Folder; depth: number }> => [
      { folder, depth },
      ...folderOptions(folders, folder.id, depth + 1),
    ]);
}
