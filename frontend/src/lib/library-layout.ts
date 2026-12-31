import { useSyncExternalStore } from "react";

/** How the library shows papers, as in a file manager. */
export type LibraryLayout = "list" | "grid" | "columns";

const KEY = "intuitread.library.layout";
const listeners = new Set<() => void>();
let now: LibraryLayout | null = null;

function read(): LibraryLayout {
  if (now) return now;
  let kept: string | null = null;
  try {
    kept = window.localStorage.getItem(KEY);
  } catch {
    // storage is blocked: a list
  }
  return (now = kept === "grid" || kept === "columns" ? kept : "list");
}

export function setLibraryLayout(next: LibraryLayout) {
  now = next;
  try {
    window.localStorage.setItem(KEY, next);
  } catch {
    // storage is blocked: only for now
  }
  listeners.forEach((each) => each());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useLibraryLayout = () => useSyncExternalStore(subscribe, read, () => "list" as const);
