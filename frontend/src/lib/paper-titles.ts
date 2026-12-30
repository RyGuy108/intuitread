"use client";

import { useSyncExternalStore } from "react";

import { client, type PaperSummary } from "./api";

// A tiny shared cache of paper titles so every Markdown block can resolve [[links]]
// without each one fetching the library.
type Titles = ReadonlyArray<Pick<PaperSummary, "id" | "title">>;
let titles: Titles = [];
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function refreshPaperTitles(): Promise<void> {
  loading = client
    .papers()
    .then((papers) => {
      titles = papers.map(({ id, title }) => ({ id, title }));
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

export function usePaperTitles(): Titles {
  return useSyncExternalStore(
    subscribe,
    () => titles,
    () => empty,
  );
}
