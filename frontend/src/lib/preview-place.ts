/** Where a preview goes beside the words it belongs to, and how large its picture can be. */

export interface Anchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Placement {
  left: number;
  width: number;
  /** From the top of the window when it goes under the words, from the bottom when over them. */
  top?: number;
  bottom?: number;
  image: { width: number; height: number } | null;
}

const EDGE = 12;
const GAP = 6;
const PADDING = 24;
/** Wide enough for the actions on one line. */
const MIN_WIDTH = 360;
const MAX_WIDTH = 760;

/**
 * Under the words, so the line being read stays in view, unless the picture has to shrink there
 * and there is more room above. The picture keeps the size it has on the page when it fits, and is
 * never enlarged. `chrome` is the height of everything in the preview but the picture.
 */
export function placePreview(
  anchor: Anchor,
  picture: { width: number; height: number } | null,
  chrome: number,
  view: { width: number; height: number },
): Placement {
  const below = view.height - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  const wanted = (picture?.height ?? 0) + chrome;
  const under = wanted <= below || below >= above;
  const widest = Math.min(MAX_WIDTH, view.width - EDGE * 2);
  let image: Placement["image"] = null;
  if (picture) {
    const room = Math.max(80, (under ? below : above) - chrome);
    const shrink = Math.min(1, (widest - PADDING) / picture.width, room / picture.height);
    image = { width: Math.round(picture.width * shrink), height: Math.round(picture.height * shrink) };
  }
  const width = Math.min(widest, Math.max(MIN_WIDTH, (image?.width ?? 0) + PADDING));
  const left = Math.max(EDGE, Math.min(anchor.left - EDGE, view.width - width - EDGE));
  return { left, width, image, ...(under ? { top: anchor.bottom + GAP } : { bottom: view.height - anchor.top + GAP }) };
}
