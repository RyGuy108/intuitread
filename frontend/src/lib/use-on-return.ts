"use client";

import { useEffect, useRef } from "react";

/** Coming back fires both a focus and a visibility event; one refresh is enough. */
const APART_MS = 1000;

/**
 * Calls back when the reader returns to this window, to show what was written meanwhile by their
 * own assistant (Claude, say, through the MCP server) or in another tab.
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
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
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
