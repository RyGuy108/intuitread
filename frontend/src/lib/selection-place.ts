/** Where selected text is on screen, and the part of the window the pages are seen through. */
export interface SelectedPlace {
  /** The middle of its last line. */
  x: number;
  /** From its first line to its last. */
  top: number;
  bottom: number;
  /** Its last line. */
  end: { top: number; bottom: number };
  view: { top: number; bottom: number };
}

const BAR_HEIGHT = 40;
const GAP = 8;

/**
 * The top of the bar over selected text: under the last line, or above that line where there is no
 * room under it. A selection longer than the window keeps its bar at the edge. Null once none of
 * the text is in view.
 */
export function barTop({ top, bottom, end, view }: SelectedPlace): number | null {
  if (bottom <= view.top || top >= view.bottom) return null;
  const highest = view.top + GAP;
  const lowest = view.bottom - GAP - BAR_HEIGHT;
  const under = end.bottom + GAP;
  const above = end.top - GAP - BAR_HEIGHT;
  const place = [under, above].find((y) => y >= highest && y <= lowest);
  return place ?? Math.max(highest, Math.min(lowest, under));
}

/** The same text after the pages were scrolled. */
export const scrolled = (place: SelectedPlace, by: number): SelectedPlace => ({
  ...place,
  top: place.top - by,
  bottom: place.bottom - by,
  end: { top: place.end.top - by, bottom: place.end.bottom - by },
});
