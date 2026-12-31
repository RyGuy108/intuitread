"use client";

// A notebook and the papers it draws on can be in different windows, on different screens. What is
// taken from a paper goes to the window that shows the notebook, and a notebook that is open twice
// is kept the same in both. The windows talk over a BroadcastChannel, as in windows.ts.

import { useSyncExternalStore } from "react";

import type { Clip } from "./notebook-clips";
import { isAlone } from "./windows";

/** A window that is there takes a clip well within this time. */
const TAKEN_MS = 700;

type Message =
  | { type: "who" }
  | { type: "shows"; from: string; id: string }
  | { type: "leaves"; from: string }
  | { type: "clip"; to: string; id: string; clip: Clip; key: string; until: number }
  | { type: "taken"; key: string }
  | { type: "saved"; id: string; revision: number };

const ME = Math.random().toString(36).slice(2);
/** The notebook in view in each other window, the last one shown at the end. */
const shown = new Map<string, string>();
const watching = new Set<() => void>();
const taken = new Map<string, () => void>();
/** The newest version of each notebook that another window has saved. */
const newest = new Map<string, number>();
const following = new Set<(id: string, revision: number) => void>();
let here: { id: string; onClip: (clip: Clip) => void } | null = null;
let channel: BroadcastChannel | null = null;

function join(): BroadcastChannel | null {
  if (channel || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel("intuitread.notebooks");
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    switch (data.type) {
      case "who":
        return tellHere();
      case "shows":
        if (shown.get(data.from) === data.id) return;
        shown.delete(data.from);
        shown.set(data.from, data.id);
        return watching.forEach((callback) => callback());
      case "leaves":
        if (shown.delete(data.from)) watching.forEach((callback) => callback());
        return;
      case "clip":
        // Too late, the other window has already put it somewhere else.
        if (data.to !== ME || here?.id !== data.id || Date.now() > data.until) return;
        tell({ type: "taken", key: data.key });
        return here.onClip(data.clip);
      case "taken":
        return taken.get(data.key)?.();
      case "saved":
        newest.set(data.id, Math.max(data.revision, newest.get(data.id) ?? 0));
        return following.forEach((callback) => callback(data.id, data.revision));
    }
  };
  tell({ type: "who" });
  return channel;
}

function tell(message: Message): void {
  join()?.postMessage(message);
}

/** A tab in the background is not in view. A window of its own is, even when others lie over it. */
const inView = () => !document.hidden || isAlone(window.location.search);

function tellHere(): void {
  tell(here && inView() ? { type: "shows", from: ME, id: here.id } : { type: "leaves", from: ME });
}

/** This window shows the notebook, and takes what others send to it, until the returned stop. */
export function showNotebook(id: string, onClip: (clip: Clip) => void): () => void {
  const mine = { id, onClip };
  here = mine;
  tellHere();
  const leave = () => tell({ type: "leaves", from: ME });
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", tellHere);
  document.addEventListener("visibilitychange", tellHere);
  return () => {
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", tellHere);
    document.removeEventListener("visibilitychange", tellHere);
    if (here !== mine) return;
    here = null;
    leave();
  };
}

const subscribe = (callback: () => void) => {
  join();
  watching.add(callback);
  return () => void watching.delete(callback);
};

/** The notebook in view in another window, the one shown last if there are several. */
export const useNotebookElsewhere = (): string | null => useSyncExternalStore(subscribe, () => [...shown.values()].at(-1) ?? null, () => null);

/** Puts something in a notebook that another window shows. False when none took it. */
export async function sendClipElsewhere(id: string, clip: Clip): Promise<boolean> {
  const to = [...shown].findLast(([, notebook]) => notebook === id)?.[0];
  if (!to) return false;
  const key = Math.random().toString(36).slice(2);
  const arrived = await new Promise<boolean>((resolve) => {
    taken.set(key, () => resolve(true));
    setTimeout(() => resolve(false), TAKEN_MS);
    tell({ type: "clip", to, id, clip, key, until: Date.now() + TAKEN_MS / 2 });
  });
  taken.delete(key);
  // It crashed, or it would have said that it leaves.
  if (!arrived && shown.delete(to)) watching.forEach((callback) => callback());
  return arrived;
}

export const announceWriting = (id: string, revision: number) => tell({ type: "saved", id, revision });

/** Calls back when another window has saved a later version than `revision`, or has already. */
export function followWriting(id: string, revision: number, callback: () => void): () => void {
  join();
  const follow = (saved: string) => saved === id && callback();
  following.add(follow);
  if ((newest.get(id) ?? 0) > revision) callback();
  return () => void following.delete(follow);
}
