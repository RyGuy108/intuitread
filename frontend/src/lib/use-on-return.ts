"use client";

import { useEffect, useRef } from "react";

import { onSavedElsewhere } from "./windows";

/** Coming back fires both a focus and a visibility event; one refresh is enough. */
const APART_MS = 1000;
/** Saves in another window come in bursts, such as one for each page of a highlight. */
const SETTLED_MS = 300;

/**
 * Calls back when the reader returns to this window, to show what was written meanwhile by their
 * own assistant (Claude, say, through the MCP server) or in another tab. A window in view beside
 * the other one is told as soon as something is saved there.
 */
export function useOnReturn(callback: () => void): void {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => {
    let last = 0;
    const onReturn = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < APART_MS) return;
      last = Date.now();
      latest.current();
    };
    let settling: ReturnType<typeof setTimeout> | undefined;
    const stop = onSavedElsewhere(() => {
      clearTimeout(settling);
      // Out of view, it is read again on return.
      settling = setTimeout(() => document.visibilityState === "visible" && latest.current(), SETTLED_MS);
    });
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      stop();
      clearTimeout(settling);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, []);
}

/** The list with the items it did not have yet at the end. Nothing here is taken away or changed. */
export function withNew<T extends { id: string }>(now: T[], fresh: T[]): T[] {
  const known = new Set(now.map((item) => item.id));
  const added = fresh.filter((item) => !known.has(item.id));
  return added.length ? [...now, ...added] : now;
}

/**
 * The list as it is saved, for one that can be changed in two windows at once. `before` is the list
 * when the saved one was asked for: what was added or taken away here since then stays so. An item
 * that is `writing` stays as it is here.
 */
export function withSaved<T extends { id: string }>(before: T[], now: T[], saved: T[], writing: (id: string) => boolean): T[] {
  const old = new Set(before.map((item) => item.id));
  const mine = new Map(now.map((item) => [item.id, item]));
  const theirs = new Map(saved.map((item) => [item.id, item]));
  const next = [
    ...now.filter((item) => theirs.has(item.id) || !old.has(item.id) || writing(item.id)),
    ...saved.filter((item) => !mine.has(item.id) && !old.has(item.id)),
  ].map((item) => {
    const fresh = theirs.get(item.id);
    // Changed here since: the saved one may be from before that.
    const touched = before.find((each) => each.id === item.id) !== mine.get(item.id) && mine.has(item.id);
    return !fresh || touched || writing(item.id) || JSON.stringify(fresh) === JSON.stringify(item) ? item : fresh;
  });
  return next.length === now.length && next.every((item, index) => item === now[index]) ? now : next;
}
