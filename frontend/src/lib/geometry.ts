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

/**
 * Find the paragraph under a click from the text layer's line boxes. Works on single and
 * two-column layouts: only lines that overlap the clicked line horizontally belong to its column,
 * and the paragraph ends where the vertical gap grows past about one line.
 */
export function paragraphAt(boxes: TextBox[], x: number, y: number): { text: string; box: Box } | null {
  const lines = groupLines(boxes);
  const hit = lines.findIndex(
    (line) => y >= line.top - 2 && y <= line.bottom + 2 && x >= line.left - 8 && x <= line.right + 8,
  );
  if (hit === -1) return null;
  const column = lines
    .filter((line) => overlap(line, lines[hit]) > 0.3)
    .sort((a, b) => a.top - b.top);
  const index = column.indexOf(lines[hit]);
  const height = lines[hit].bottom - lines[hit].top;
  // Most papers mark a new paragraph by indenting its first line, or by ending the previous one
  // short, rather than with a blank gap. Treat either as a boundary.
  const columnLeft = Math.min(...column.map((l) => l.left));
  const columnRight = Math.max(...column.map((l) => l.right));
  const startsParagraph = (i: number) => {
    const indent = column[i].left - columnLeft;
    const previousShort = i > 0 && column[i - 1].right < columnRight - height * 3;
    return (indent > height * 0.8 && indent < height * 6) || previousShort;
  };
  const joined = (i: number) => column[i + 1].top - column[i].bottom < height * 0.75;
  let first = index;
  while (first > 0 && joined(first - 1) && !startsParagraph(first)) first -= 1;
  let last = index;
  while (last < column.length - 1 && joined(last) && !startsParagraph(last + 1)) last += 1;
  const chosen = column.slice(first, last + 1);
  const text = chosen
    .map((line) => line.text)
    .join("\n")
    .replace(/-\n(\w)/g, "$1")
    .replace(/\s*\n\s*/g, " ")
    .trim();
  if (!text) return null;
  return {
    text,
    box: {
      left: Math.min(...chosen.map((l) => l.left)),
      right: Math.max(...chosen.map((l) => l.right)),
      top: chosen[0].top,
      bottom: chosen[chosen.length - 1].bottom,
    },
  };
}

type Line = TextBox;

function groupLines(boxes: TextBox[]): Line[] {
  const sorted = boxes
    .filter((b) => b.text.trim() && b.bottom > b.top)
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Line[] = [];
  for (const box of sorted) {
    const height = box.bottom - box.top;
    // Same line only if vertically aligned AND close horizontally (keeps two columns apart).
    const line = lines.find(
      (l) =>
        Math.abs(l.top - box.top) < height * 0.5 &&
        box.left <= l.right + height * 2 &&
        box.right >= l.left - height * 2,
    );
    if (line) {
      const before = box.left < line.left;
      line.text = before ? `${box.text} ${line.text}` : `${line.text} ${box.text}`;
      line.left = Math.min(line.left, box.left);
      line.right = Math.max(line.right, box.right);
      line.top = Math.min(line.top, box.top);
      line.bottom = Math.max(line.bottom, box.bottom);
    } else {
      lines.push({ ...box });
    }
  }
  return lines;
}

function overlap(a: Box, b: Box): number {
  const shared = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  return shared / Math.min(a.right - a.left, b.right - b.left);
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
