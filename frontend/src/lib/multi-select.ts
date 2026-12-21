/** Rules for selecting several rows at once, kept apart from the DOM so they can be tested. */

export interface RowBand {
  id: string;
  top: number;
  bottom: number;
}

/** How a drag changes what was selected before it started. */
export type CombineMode = "replace" | "toggle" | "add" | "remove";

/** The rows a drag from one height to another passes over, in either direction. */
export function rowsBetween(rows: RowBand[], from: number, to: number): string[] {
  const top = Math.min(from, to);
  const bottom = Math.max(from, to);
  return rows.filter((row) => row.top < bottom && row.bottom > top).map((row) => row.id);
}

export function combine(before: ReadonlySet<string>, hits: string[], mode: CombineMode): Set<string> {
  if (mode === "replace") return new Set(hits);
  const next = new Set(before);
  for (const id of hits) {
    if (mode === "remove" || (mode === "toggle" && before.has(id))) next.delete(id);
    else next.add(id);
  }
  return next;
}

/** Every row from one to the other, both included. Just the last one when the first is not listed. */
export function rangeOf(order: string[], from: string | null, to: string): string[] {
  const start = from === null ? -1 : order.indexOf(from);
  const end = order.indexOf(to);
  if (end < 0) return [];
  if (start < 0) return [to];
  return order.slice(Math.min(start, end), Math.max(start, end) + 1);
}

/** Pixels to scroll per frame while a drag is held near the top or bottom of the window. */
export function edgeScroll(y: number, height: number, zone = 48, fastest = 18): number {
  if (y < zone) return -Math.ceil((Math.min(zone - y, zone) / zone) * fastest);
  if (y > height - zone) return Math.ceil((Math.min(y - (height - zone), zone) / zone) * fastest);
  return 0;
}
