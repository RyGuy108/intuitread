import { useMemo, useSyncExternalStore } from "react";

import type { NotebookSummary } from "./api";
import { keep } from "./durable";
import { notebooks } from "./notebook-store";

/** The notebooks last used, by the paper they were beside and by folder. The latest is at the end. */
export interface Used {
  papers: ReadonlyMap<string, string>;
  /** By the id of the folder, or "" for what is in none. */
  folders: ReadonlyMap<string, string>;
}

/** Papers and folders to remember, so that this never fills the browser's storage. */
const MOST = 500;
const KEY = "intuitread.notebook.beside";
const NOTHING: Used = { papers: new Map(), folders: new Map() };

const withLast = (map: ReadonlyMap<string, string>, key: string, id: string): ReadonlyMap<string, string> => {
  if (map.get(key) === id) return map;
  const next = new Map(map);
  next.delete(key);
  next.set(key, id);
  while (next.size > MOST) next.delete(next.keys().next().value!);
  return next;
};

/** The folder is undefined until it is known, and is left out then. */
export function withUsed(used: Used, notebookId: string, { paperId, folderId }: { paperId?: string; folderId?: string | null }): Used {
  const papers = paperId ? withLast(used.papers, paperId, notebookId) : used.papers;
  const folders = folderId === undefined ? used.folders : withLast(used.folders, folderId ?? "", notebookId);
  return papers === used.papers && folders === used.folders ? used : { papers, folders };
}

/** The notebook to open beside a paper: the last one used with it or, for a paper read without one,
 * with its folder. Null when the reader is to choose, which no other notebook does for them. */
export function notebookFor(all: NotebookSummary[], used: Used, paperId: string, folderId: string | null | undefined): NotebookSummary | null {
  const find = (id: string | undefined) => all.find((each) => each.id === id);
  return find(used.papers.get(paperId)) ?? (folderId === undefined ? undefined : find(used.folders.get(folderId ?? ""))) ?? null;
}

// Each window keeps its own, and a new window starts with what was last used in any.
let now: Used | null = null;
const listeners = new Set<() => void>();

function usedNotebooks(): Used {
  if (now) return now;
  const read = (pairs: unknown) => new Map((Array.isArray(pairs) ? pairs : []).filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2 && pair.every((each) => typeof each === "string")));
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { papers?: unknown; folders?: unknown } | null;
    now = { papers: read(saved?.papers), folders: read(saved?.folders) };
  } catch {
    now = NOTHING; // storage is blocked, or not ours
  }
  return now;
}

/** A notebook is written in, or open beside a paper: that is where it comes back to. */
export function rememberNotebook(notebookId: string, at: { paperId?: string; folderId?: string | null }): void {
  const next = withUsed(usedNotebooks(), notebookId, at);
  if (next === now) return;
  now = next;
  keep(KEY, { papers: [...next.papers], folders: [...next.folders], at: Date.now() });
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The notebook of a paper as it is now, for what is done outside of drawing. */
export const notebookNow = (paperId: string, folderId: string | null | undefined): NotebookSummary | null => notebookFor(notebooks.now() ?? [], usedNotebooks(), paperId, folderId);

export function useNotebookBeside(paperId: string, folderId: string | null | undefined): NotebookSummary | null {
  const all = notebooks.use();
  const used = useSyncExternalStore(subscribe, usedNotebooks, () => NOTHING);
  return useMemo(() => (all ? notebookFor(all, used, paperId, folderId) : null), [all, used, paperId, folderId]);
}
