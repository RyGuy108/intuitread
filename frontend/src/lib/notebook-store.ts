"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";

import { client, type Folder, type HighlightColor, type LinkedFrom, type MediaFile, type NotebookPin, type NotebookSummary, type NotebookUse, type OutsideSource, type Paper, type ReaderNote, type WebLink } from "./api";
import { addPicture } from "./notebook-images";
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

export const share = <T,>(ask: () => Promise<T>) => {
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
/** The notebooks and headings that can be linked to, and those in the trash. */
export const notebookPlaces = share(client.notebookPlaces);
export const outsideSources = share<OutsideSource[]>(client.outsideSources);
export const media = share<MediaFile[]>(client.media);
// The list has all that a citation needs; its type says less.
export const libraryPapers = share<Paper[]>(() => client.papers() as Promise<Paper[]>);
export const folders = share<Folder[]>(client.folders);
export const websites = share<WebLink[]>(client.webLinks);

const NO_FOLDERS: Folder[] = [];
/** The folders, asked for again when `folderId` is not among them: it may have been made just now. */
export function useFolders(folderId: string | null): Folder[] {
  const all = folders.use() ?? NO_FOLDERS;
  const known = !folderId || all.some(({ id }) => id === folderId);
  useEffect(() => {
    if (!known) void folders.refresh().catch(() => undefined);
  }, [known]);
  return all;
}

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

/** Made only when the reader asks for a new one. */
export async function startNotebook(title: string, folderId: string | null): Promise<NotebookSummary> {
  const made = await client.createNotebook(title, folderId);
  notebooks.set((all) => [made, ...(all ?? [])]);
  return made;
}

/** A notebook with what a Word file has. Only once the file was read, so that none is left empty. */
export async function notebookFromWord(file: File, folderId: string | null): Promise<string> {
  const { fromWord } = await import("./word-import");
  const { title, doc, comments, lost } = await fromWord(new Uint8Array(await file.arrayBuffer()), (data, type, name) => addPicture(new File([data as BlobPart], name, { type })).then((attrs) => ({ ...attrs })));
  const made = await startNotebook(title || file.name.replace(/\.docx$/i, ""), folderId);
  await client.saveNotebook(made.id, doc, made.revision);
  void notebooks.refresh().catch(() => undefined);
  const many = (count: number, what: string) => count && `${count} ${what}${count === 1 ? "" : "s"}`;
  const left = [many(lost, "picture"), many(comments, "comment")].filter(Boolean).join(" and ");
  if (left) notices.set(made.id, `${left} of the Word file could not be brought along.`);
  return made.id;
}
/** What a notebook says when it is opened, once. */
const notices = new Map<string, string>();
export const noticeOf = (id: string): string | null => notices.get(id) ?? null;
export const forgetNotice = (id: string) => void notices.delete(id);

export const changeNotebook = (changed: NotebookSummary) =>
  notebooks.set((all) => all?.map((each) => (each.id === changed.id ? { ...each, ...changed } : each)) ?? null);

const pins = share<NotebookPin[]>(client.pins);
const NO_PINS: NotebookPin[] = [];

/** The tags that were set up in Settings, which are offered before any note has them. */
export const noteTags = share<string[]>(() => client.noteTags().then(({ tags }) => tags));
let savingTags: Promise<unknown> = Promise.resolve();
/** Changes them everywhere at once. They are saved in the order they were changed. */
export async function changeNoteTags(change: (tags: string[]) => string[]): Promise<void> {
  if (!noteTags.now()) await noteTags.refresh();
  const next = change(noteTags.now() ?? []);
  noteTags.set(() => next);
  const saving = savingTags.catch(() => undefined).then(() => client.setNoteTags(next));
  savingTags = saving;
  try {
    await saving;
  } catch (caught) {
    await noteTags.refresh().catch(() => undefined);
    throw caught;
  }
}

const linked = new Map<string, Sharing<LinkedFrom[]>>();
/** Where the other notebooks link to this one. */
export function useLinkedFrom(notebookId: string): LinkedFrom[] {
  let shared = linked.get(notebookId);
  if (!shared) linked.set(notebookId, (shared = share(() => client.linkedFrom(notebookId))));
  return shared.use() ?? NO_LINKS;
}
const NO_LINKS: LinkedFrom[] = [];

/** After a notebook was renamed, deleted or recovered, or its headings changed. */
export function refreshLinks(): void {
  for (const shared of [notebookPlaces, ...linked.values()]) if (shared.watched) void shared.refresh().catch(() => undefined);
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
  for (const shared of linked.values()) if (shared.watched) void shared.refresh().catch(() => undefined);
  for (const [paperId, shared] of uses) if (paperId && shared.now()) void shared.refresh().catch(() => undefined);
}

export interface Pins {
  ids: string[];
  has: (noteId: string) => boolean;
  toggle: (noteId: string) => Promise<void>;
}

/** Pins a note to a notebook, or takes it off. It shows at once wherever the pins do. */
export async function pinNote(notebookId: string, noteId: string, pinned: boolean): Promise<void> {
  const others = (all: NotebookPin[] | null) => (all ?? []).filter((pin) => pin.notebook_id !== notebookId || pin.note_id !== noteId);
  pins.set((all) => [...(pinned ? [{ notebook_id: notebookId, note_id: noteId }] : []), ...others(all)]);
  try {
    const after = await client.setPinned(notebookId, noteId, pinned);
    pins.set((all) => [
      ...after.note_ids.map((id) => ({ notebook_id: notebookId, note_id: id })),
      ...(all ?? []).filter((pin) => pin.notebook_id !== notebookId),
    ]);
  } catch (caught) {
    await pins.refresh().catch(() => undefined);
    throw caught;
  }
}

/** The notes pinned to one notebook. */
export function usePins(notebookId: string): Pins {
  const all = pins.use() ?? NO_PINS;
  return useMemo(() => {
    const ids = all.filter((pin) => pin.notebook_id === notebookId).map((pin) => pin.note_id);
    return { ids, has: (noteId) => ids.includes(noteId), toggle: (noteId) => pinNote(notebookId, noteId, !ids.includes(noteId)) };
  }, [all, notebookId]);
}

/** The notebooks that one note is pinned to. */
export function usePinnedTo(noteId: string): string[] {
  const all = pins.use() ?? NO_PINS;
  return useMemo(() => all.filter((pin) => pin.note_id === noteId).map((pin) => pin.notebook_id), [all, noteId]);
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
