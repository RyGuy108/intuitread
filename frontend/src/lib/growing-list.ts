"use client";

import { useEffect, useState } from "react";

/** More rows than fit on a tall screen. */
export const FIRST_ROWS = 40;
/** Few enough that a click or a scroll in between is answered at once. */
const MORE_ROWS = 100;

/**
 * How many rows of a long list to draw. The first ones are drawn at once, so the page can be read,
 * and the rest follow a few at a time. All of them end up on the page, for the browser's own search.
 *
 * `scope` names the list being shown; another list starts from the top again. `first` is for coming
 * back to a list that was scrolled down.
 */
export function useGrowingList(total: number, scope: string, first = FIRST_ROWS): number {
  const [drawn, setDrawn] = useState({ scope, rows: first });
  const rows = drawn.scope === scope ? drawn.rows : FIRST_ROWS;
  if (drawn.scope !== scope) setDrawn({ scope, rows });

  useEffect(() => {
    if (rows >= total) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // After the next frame, so that the rows so far are on screen first. A tab in the background
    // draws no frames; it goes on when it is looked at.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setDrawn({ scope, rows: rows + MORE_ROWS }), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [rows, total, scope]);

  return Math.min(rows, total);
}

/** The least a row of the paper list is high, in pixels. */
const ROW_HEIGHT = 50;

/** The rows it takes to fill a page that is scrolled this far, and the screen after it. */
export const rowsToReach = (scrolled: number, screen: number): number =>
  Math.max(FIRST_ROWS, Math.ceil((scrolled + 2 * screen) / ROW_HEIGHT));

/** A list that was read again, keeping what did not change, so that it isn't drawn again. */
export function keepSame<T extends { id: string }>(now: T[], fresh: T[]): T[] {
  const known = new Map(now.map((item) => [item.id, item]));
  const next = fresh.map((item) => {
    const old = known.get(item.id);
    return old && JSON.stringify(old) === JSON.stringify(item) ? old : item;
  });
  return next.length === now.length && next.every((item, index) => item === now[index]) ? now : next;
}
