"use client";

import { useSyncExternalStore } from "react";

import { client, type NotebookSummary } from "./api";
import { forgetPlace } from "./notebook-place";
import { notebooks, refreshLinks } from "./notebook-store";

/** The notebook that was deleted last, for as long as the note about it is shown. */
interface Trashed {
  id: string;
  title: string;
  /** It was open, and opens again when this is undone. */
  wasOpen: boolean;
}

let trashed: Trashed | null = null;
const listeners = new Set<() => void>();

function show(next: Trashed | null): void {
  trashed = next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useTrashed = () => useSyncExternalStore(subscribe, () => trashed, () => null);
export const dismissTrashed = () => show(null);

/** Nothing is asked first: it stays in the trash for 30 days, and a note offers to undo it. */
export async function trashNotebook({ id, title }: Pick<NotebookSummary, "id" | "title">, wasOpen = false): Promise<void> {
  await client.deleteNotebook(id);
  notebooks.set((all) => all?.filter((each) => each.id !== id) ?? null);
  refreshLinks();
  show({ id, title: title.trim(), wasOpen });
}

let opener: ((id: string) => void) | null = null;
/** The open tabs take back a notebook that was closed by deleting it, until the returned stop. */
export function takeBack(open: (id: string) => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}
/** False when no tabs are on screen, as in the library. */
export function openAgain(id: string): boolean {
  opener?.(id);
  return opener !== null;
}

export async function recoverNotebook(id: string): Promise<void> {
  const back = await client.recoverNotebook(id);
  notebooks.set((all) => [back, ...(all ?? []).filter((each) => each.id !== id)]);
  refreshLinks();
  void notebooks.refresh().catch(() => undefined); // in its own place in the list
  if (trashed?.id === id) show(null);
}

export async function deleteForGood(id: string): Promise<void> {
  await client.deleteNotebookForGood(id);
  forgetPlace(id);
  refreshLinks();
  if (trashed?.id === id) show(null);
}
