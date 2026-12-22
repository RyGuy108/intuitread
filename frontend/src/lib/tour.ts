/** The first-time guide: which tours were seen, and where a step's card goes beside its target. */
export type TourId = "library" | "reader";

const KEY = "intuitread.tour";

/** With storage blocked a tour counts as seen: better no guide than one that opens on every visit. */
export function tourSeen(id: TourId): boolean {
  try {
    return window.localStorage.getItem(`${KEY}.${id}`) !== null;
  } catch {
    return true;
  }
}

export function markTourSeen(id: TourId): void {
  try {
    window.localStorage.setItem(`${KEY}.${id}`, "seen");
  } catch {
    // Storage is blocked, and then tourSeen() already says seen.
  }
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

const GAP = 14;
const EDGE = 12;

/**
 * The card's top left corner: on the first side of the target with room for it (right, below,
 * left, above), kept inside the window. In the middle of the window when there is no target.
 */
export function placeCard(target: Box | null, card: Size, view: Size): { left: number; top: number } {
  const clamp = (value: number, size: number, room: number) => Math.max(EDGE, Math.min(value, room - size - EDGE));
  if (!target) return { left: clamp((view.width - card.width) / 2, card.width, view.width), top: clamp((view.height - card.height) / 2, card.height, view.height) };
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const alongside = clamp(target.top, card.height, view.height);
  const centered = clamp(target.left + target.width / 2 - card.width / 2, card.width, view.width);
  if (right + GAP + card.width + EDGE <= view.width) return { left: right + GAP, top: alongside };
  if (bottom + GAP + card.height + EDGE <= view.height) return { left: centered, top: bottom + GAP };
  if (target.left - GAP - card.width >= EDGE) return { left: target.left - GAP - card.width, top: alongside };
  return { left: centered, top: clamp(target.top - GAP - card.height, card.height, view.height) };
}
