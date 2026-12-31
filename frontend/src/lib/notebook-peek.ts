import type { Rect } from "./api";
import { findQuote, findQuotePart } from "./anchors";
import { crop, cropObject } from "./crops";
import type { Box } from "./geometry";
import { docOf, objectOf } from "./notebook-figures";
import { pageText, rectsOverlap, toLines, type TextLine } from "./references";
import { toRawItems } from "./structure";

/** What a citation in a notebook leads to, shown on hover: a piece of the page itself. */
export interface Peek {
  src: string;
  width: number;
  height: number;
  /** The sentence, as fractions of the picture. */
  marks: Rect[];
}

/** Lines of the paper shown before and after the sentence. */
const AROUND = 3;
/** The tallest piece of a page that is shown, in PDF units. */
const TALLEST = 300;

/** The lines around a sentence in its own column, and the box to cut out for them. */
export function around(lines: TextLine[], marks: Box[]): Box {
  const from = Math.min(...marks.map((box) => box.left));
  const to = Math.max(...marks.map((box) => box.right));
  const top = Math.min(...marks.map((box) => box.top));
  const bottom = Math.max(...marks.map((box) => box.bottom));
  const column = lines.filter((line) => line.left < to && line.right > from).sort((a, b) => a.top - b.top);
  const height = Math.max(8, ...column.filter((line) => line.bottom > top && line.top < bottom).map((line) => line.bottom - line.top));
  // A gap of several lines ends the text around it: what follows is a figure or another section.
  const reach = (each: TextLine[], edge: number, side: "top" | "bottom") => {
    let at = edge;
    for (const line of each.slice(0, AROUND)) {
      const gap = side === "top" ? at - line.bottom : line.top - at;
      if (gap > height * 2) break;
      at = side === "top" ? Math.min(at, line.top) : Math.max(at, line.bottom);
    }
    return at;
  };
  const start = reach(column.filter((line) => line.bottom <= top + height / 2).reverse(), top, "top");
  const end = Math.min(reach(column.filter((line) => line.top >= bottom - height / 2), bottom, "bottom"), start + TALLEST);
  const shown = column.filter((line) => line.bottom > start && line.top < end);
  return {
    left: Math.min(from, ...shown.map((line) => line.left)) - 6,
    right: Math.max(to, ...shown.map((line) => line.right)) + 6,
    top: start - 4,
    bottom: end + 1,
  };
}

async function sentence(paperId: string, pageNumber: number, quote: string): Promise<Peek | null> {
  const doc = await docOf(paperId);
  if (pageNumber > doc.numPages) return null;
  const page = await doc.getPage(pageNumber);
  const { width, height, transform } = page.getViewport({ scale: 1 });
  const lines = toLines(toRawItems((await page.getTextContent()).items, height, transform));
  const { text, rects } = pageText(lines, { width, height });
  // A passage that runs onto the next page is found by how it starts.
  const found = findQuote(text, quote) ?? findQuotePart(text, quote, "start");
  if (!found) return null;
  const boxes = rects(...found).map(({ x, y, w, h }) => ({ left: x * width, top: y * height, right: (x + w) * width, bottom: (y + h) * height }));
  if (!boxes.length) return null;
  const box = around(lines, boxes);
  const picture = await crop(doc, pageNumber, { left: Math.max(0, box.left), top: Math.max(0, box.top), right: box.right, bottom: box.bottom }, false);
  if (!picture) return null;
  const marks = boxes
    .map((mark) => ({
      x: (mark.left - picture.box.left) / picture.width,
      y: (mark.top - picture.box.top) / picture.height,
      w: (mark.right - mark.left) / picture.width,
      h: (mark.bottom - mark.top) / picture.height,
    }))
    .filter((mark) => rectsOverlap(mark, { x: 0, y: 0, w: 1, h: 1 }));
  return { src: picture.src, width: picture.width, height: picture.height, marks };
}

async function object(paperId: string, page: number | null, label: string): Promise<Peek | null> {
  const found = await objectOf(paperId, label, page);
  const picture = found && (await cropObject(found.doc, found.object));
  return picture && { src: picture.src, width: picture.width, height: picture.height, marks: [] };
}

export interface PeekAt {
  paperId: string | null;
  page: number | null;
  quote: string | null;
  /** "Figure 3", for a figure, table or equation. */
  object?: string | null;
}

/** Whether a citation is of a place in a paper that can be shown. */
export const canPeek = ({ paperId, page, quote, object }: PeekAt): boolean => !!paperId && !!(object || (quote && page));

const peeks = new Map<string, Promise<Peek | null>>();
const KEPT = 40;

export function peek(at: PeekAt): Promise<Peek | null> {
  if (!canPeek(at)) return Promise.resolve(null);
  const key = JSON.stringify([at.paperId, at.page, at.object || at.quote]);
  let found = peeks.get(key);
  if (!found) {
    found = at.object ? object(at.paperId!, at.page, at.object) : sentence(at.paperId!, at.page!, at.quote!);
    peeks.set(key, found);
    found.catch(() => peeks.delete(key)); // the paper may open the next time
    for (const old of peeks.keys()) {
      if (peeks.size <= KEPT) break;
      peeks.delete(old);
    }
  }
  return found;
}
