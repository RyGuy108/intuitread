"use client";

import { createContext, useSyncExternalStore } from "react";

import { client, type Folder, type PaperSummary } from "./api";
import { researchOf } from "./folder-path";

/** The folder of the paper that a note is on. */
export const NotedIn = createContext<string | null>(null);

// A tiny shared cache of paper titles so every Markdown block can resolve [[links]]
// without each one fetching the library.
type Titles = ReadonlyArray<Pick<PaperSummary, "id" | "title" | "folder_id">>;
let titles: Titles = [];
let folders: Folder[] = [];
/** The same by research, with the papers of that one first. */
let nearest = new Map<string, Titles>();
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function refreshPaperTitles(): Promise<void> {
  loading = Promise.all([client.papers(), client.folders().catch(() => folders)])
    .then(([papers, allFolders]) => {
      titles = papers.map(({ id, title, folder_id }) => ({ id, title, folder_id }));
      folders = allFolders;
      nearest = new Map();
      listeners.forEach((listener) => listener());
    })
    .catch(() => {
      loading = null; // asked again by the next one that needs them
    });
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!loading) void refreshPaperTitles();
  return () => listeners.delete(listener);
}

const empty: Titles = [];

/** A paper can have a copy in several researches, so a title means the one in the same research. */
function nearestTo(folderId: string | null): Titles {
  const research = researchOf(folders, folderId);
  if (!research) return titles;
  let found = nearest.get(research);
  if (!found) {
    const near = (paper: Titles[number]) => researchOf(folders, paper.folder_id) === research;
    nearest.set(research, (found = [...titles.filter(near), ...titles.filter((paper) => !near(paper))]));
  }
  return found;
}

export function usePaperTitles(folderId: string | null = null): Titles {
  return useSyncExternalStore(
    subscribe,
    () => nearestTo(folderId),
    () => empty,
  );
}
