"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { client, type Folder, type HighlightColor, type NotebookSummary, type NotebookUse, type OutsideSource, type Paper, type ReaderNote, type WebLink } from "./api";
import { workKey, type CitedWork, type Works } from "./notebook-citations";
import { useOnReturn } from "./use-on-return";

/** Something from the server that several parts of a page show, asked for once. */
class Shared<T> {
  private value: T | null = null;
  private loading: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  constructor(private ask: () => Promise<T>) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  now = (): T | null => this.value;
  /** Whether any part of the page shows it. */
  get watched(): boolean {
    return this.listeners.size > 0;
  }
  set(change: (value: T | null) => T | null): void {
    this.value = change(this.value);
    this.listeners.forEach((listener) => listener());
  }
  /** Ask again. A failure keeps what is there. */
  refresh(): Promise<void> {
    this.loading ??= this.ask()
      .then((value) => this.set(() => value))
      .finally(() => (this.loading = null));
    return this.loading;
  }
}

function useShared<T>(shared: Shared<T>): T | null {
  const value = useSyncExternalStore(shared.subscribe, shared.now, () => null);
  useEffect(() => void shared.refresh().catch(() => undefined), [shared]);
  return value;
}

const share = <T,>(ask: () => Promise<T>) => {
  const shared = new Shared(ask);
  return Object.assign(shared, {
    use: function useIt() {
      return useShared(shared);
    },
  });
};
type Sharing<T> = ReturnType<typeof share<T>>;

export const readerNotes = share<ReaderNote[]>(client.notes);
export const notebooks = share<NotebookSummary[]>(client.notebooks);
export const outsideSources = share<OutsideSource[]>(client.outsideSources);
// The list has all that a citation needs; its type says less.
export const libraryPapers = share<Paper[]>(() => client.papers() as Promise<Paper[]>);
export const folders = share<Folder[]>(client.folders);
export const websites = share<WebLink[]>(client.webLinks);

const beside = new Map<string, Sharing<ReaderNote[]>>();
/** The notes to write a notebook with. They are others once it is moved to another `folderId`. */
export function useNotebookNotes(notebookId: string, folderId: string | null, ownFolder: boolean): ReaderNote[] | null {
  const key = `${notebookId} ${folderId} ${ownFolder}`;
  let shared = beside.get(key);
  if (!shared) beside.set(key, (shared = share(() => client.notebookNotes(notebookId, ownFolder))));
  return shared.use();
}

/** After a note is made, changed or deleted. */
export function refreshNotes(): void {
  for (const shared of [readerNotes, ...[...beside.values()].filter(({ watched }) => watched)]) void shared.refresh().catch(() => undefined);
}

/** Asks again when the reader comes back to the window, where they may have been reading. */
export function useFreshNotes(): void {
  useOnReturn(() => {
    refreshNotes();
    for (const shared of [libraryPapers, folders, outsideSources]) void shared.refresh().catch(() => undefined);
  });
}

/** Everything that can be cited, by its key. */
export function useWorks(): Works {
  const papers = libraryPapers.use();
  const sources = outsideSources.use();
  return useMemo(
    () =>
      new Map<string, CitedWork>([
        ...(papers ?? []).map((paper) => [workKey({ paperId: paper.id }), paper] as const),
        ...(sources ?? []).map((source) => [workKey({ sourceId: source.id }), source] as const),
      ]),
    [papers, sources],
  );
}

// The notebook that notes are pinned and sent to while reading: the one last written in.
const CURRENT = "intuitread.notebook.current";
const currentListeners = new Set<() => void>();

// Each window keeps its own, and a new window starts with the last one chosen in any.
let chosen: string | null | undefined;

export function currentNotebook(): string | null {
  if (chosen !== undefined) return chosen;
  try {
    return (chosen = window.localStorage.getItem(CURRENT));
  } catch {
    return (chosen = null);
  }
}

export function setCurrentNotebook(id: string | null): void {
  chosen = id;
  try {
    if (id) window.localStorage.setItem(CURRENT, id);
    else window.localStorage.removeItem(CURRENT);
  } catch {
    // storage is blocked: the latest notebook is used
  }
  currentListeners.forEach((listener) => listener());
}

const subscribeCurrent = (listener: () => void) => {
  currentListeners.add(listener);
  return () => void currentListeners.delete(listener);
};

/** The notebook to work in: the last one written in, or else the latest of the folder, or of all. */
export function useCurrentNotebook(folderId: string | null): NotebookSummary | null {
  const all = notebooks.use();
  const chosen = useSyncExternalStore(subscribeCurrent, currentNotebook, () => null);
  return useMemo(
    () => all?.find((each) => each.id === chosen) ?? all?.find((each) => folderId && each.folder_id === folderId) ?? all?.[0] ?? null,
    [all, chosen, folderId],
  );
}

export async function startNotebook(title: string, folderId: string | null): Promise<NotebookSummary> {
  const made = await client.createNotebook(title, folderId);
  notebooks.set((all) => [made, ...(all ?? [])]);
  setCurrentNotebook(made.id);
  return made;
}

export const changeNotebook = (changed: NotebookSummary) =>
  notebooks.set((all) => all?.map((each) => (each.id === changed.id ? { ...each, ...changed } : each)) ?? null);

const pins = new Map<string, Sharing<string[]>>();
function pinsOf(id: string): Sharing<string[]> {
  let shared = pins.get(id);
  if (!shared) pins.set(id, (shared = share(() => (id ? client.pins(id).then((found) => found.note_ids) : Promise.resolve([])))));
  return shared;
}

const uses = new Map<string, Sharing<NotebookUse[]>>();
/** Where a paper is used in the notebooks. */
export function useNotebookUses(paperId: string | null): NotebookUse[] {
  const key = paperId ?? "";
  let shared = uses.get(key);
  if (!shared) uses.set(key, (shared = share(() => (paperId ? client.notebookUses(paperId) : Promise.resolve([])))));
  return shared.use() ?? NO_USES;
}
const NO_USES: NotebookUse[] = [];

/** After a notebook is saved. */
export function refreshUses(): void {
  for (const [paperId, shared] of uses) if (paperId && shared.now()) void shared.refresh().catch(() => undefined);
}

export interface Pins {
  ids: string[];
  has: (noteId: string) => boolean;
  toggle: (noteId: string) => Promise<void>;
}

export function usePins(notebookId: string | null): Pins {
  const shared = pinsOf(notebookId ?? "");
  const ids = shared.use();
  const toggle = useCallback(
    async (noteId: string) => {
      if (!notebookId) return;
      const pinned = !shared.now()?.includes(noteId);
      shared.set((now) => (pinned ? [noteId, ...(now ?? [])] : (now ?? []).filter((id) => id !== noteId)));
      try {
        const after = await client.setPinned(notebookId, noteId, pinned);
        shared.set(() => after.note_ids);
      } catch (caught) {
        await shared.refresh().catch(() => undefined);
        throw caught;
      }
    },
    [shared, notebookId],
  );
  return useMemo(() => ({ ids: ids ?? [], has: (noteId) => !!ids?.includes(noteId), toggle }), [ids, toggle]);
}

/** Give a note its tags, everywhere it is listed. */
export async function tagNote(note: { id: string; kind: ReaderNote["kind"] }, tags: string[]): Promise<string[]> {
  const saved = note.kind === "margin" ? await client.updateMarginNote(note.id, { tags }) : await client.updateHighlight(note.id, { tags });
  for (const shared of [readerNotes, ...beside.values()]) {
    shared.set((all) => all?.map((each) => (each.id === note.id ? { ...each, tags: saved.tags } : each)) ?? null);
  }
  return saved.tags;
}

export const COLOR_NAMES: Record<HighlightColor, string> = { yellow: "Yellow", green: "Green", blue: "Blue", pink: "Pink" };
