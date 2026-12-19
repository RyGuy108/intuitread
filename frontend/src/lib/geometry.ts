import type { Rect } from "./api";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface TextBox extends Box {
  text: string;
}

/** Normalize client rects into page fractions and merge pieces that sit on the same line. */
export function toPageRects(rects: Box[], page: Box): Rect[] {
  const width = page.right - page.left;
  const height = page.bottom - page.top;
  if (width <= 0 || height <= 0) return [];
  const sorted = rects
    .filter((r) => r.right - r.left > 0.5 && r.bottom - r.top > 0.5)
    .map((r) => ({
      left: Math.max(r.left, page.left),
      right: Math.min(r.right, page.right),
      top: Math.max(r.top, page.top),
      bottom: Math.min(r.bottom, page.bottom),
    }))
    .filter((r) => r.right > r.left && r.bottom > r.top)
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const merged: Box[] = [];
  for (const rect of sorted) {
    const last = merged[merged.length - 1];
    const lineHeight = rect.bottom - rect.top;
    if (
      last &&
      Math.abs(last.top - rect.top) < lineHeight * 0.5 &&
      rect.left <= last.right + lineHeight
    ) {
      last.right = Math.max(last.right, rect.right);
      last.top = Math.min(last.top, rect.top);
      last.bottom = Math.max(last.bottom, rect.bottom);
    } else {
      merged.push({ ...rect });
    }
  }
  return merged.map((r) => ({
    x: round((r.left - page.left) / width),
    y: round((r.top - page.top) / height),
    w: round((r.right - r.left) / width),
    h: round((r.bottom - r.top) / height),
  }));
}

function round(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 10000) / 10000));
}

/** Text of the boxes that fall inside a region (used to give a snip some textual context). */
export function textInside(boxes: TextBox[], region: Box): string {
  return boxes
    .filter((b) => {
      const cx = (b.left + b.right) / 2;
      const cy = (b.top + b.bottom) / 2;
      return cx >= region.left && cx <= region.right && cy >= region.top && cy <= region.bottom;
    })
    .sort((a, b) => a.top - b.top || a.left - b.left)
    .map((b) => b.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
