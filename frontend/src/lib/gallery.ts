import type { Box } from "./geometry";
import { isProse, type Block } from "./structure";

/**
 * Find a paper's figures, tables and display equations from its text structure, so the reader
 * can see them all in one place. Boxes are in PDF units at scale 1, from the top-left corner.
 */

export interface CaptionEntry {
  kind: "figure" | "table";
  /** "Figure 3", "Table 2" */
  label: string;
  caption: string;
  page: number;
  /** Where the figure or table itself is, next to its caption. */
  box: Box;
}

export interface EquationEntry {
  /** The equation's number as printed, e.g. "3" or "2.1", or null when it has none. */
  number: string | null;
  text: string;
  page: number;
  box: Box;
}

const CAPTION = /^(fig(?:ure)?s?\.?|table)\s*((?:[A-Z]\.?)?\d+(?:\.\d+)?[a-z]?|[IVX]+)\s*[:.|\u2014-]\s*\S/i;
const NEXT_CAPTION = /\s(?:fig(?:ure)?\.?|table)\s*\d+[a-z]?\s*[:.]\s/i;
/** Space kept around a crop, in PDF units. */
const PAD = 4;
/** Figures and tables smaller than this (in PDF units) are probably a misread. */
const MIN_HEIGHT = 24;

/** The page's content area: where its text blocks are. */
function contentBox(blocks: Block[], fallback: Box): Box {
  if (!blocks.length) return fallback;
  return {
    left: Math.min(...blocks.map((b) => b.box.left)),
    right: Math.max(...blocks.map((b) => b.box.right)),
    top: Math.min(...blocks.map((b) => b.box.top)),
    bottom: Math.max(...blocks.map((b) => b.box.bottom)),
  };
}

const overlaps = (a: Box, left: number, right: number) => a.left < right && a.right > left;

/** Body text or a heading: the edge of a figure. Plot labels and axis ticks are not. */
function isBoundary(block: Block): boolean {
  return block.kind === "heading" || block.kind === "title" || isProse(block.text);
}

/**
 * The region a caption labels: above it for a figure, below it for a table, and the other side
 * when that side is empty (some papers put figure captions on top).
 */
export function captionRegion(
  blocks: Block[],
  caption: Block,
  kind: CaptionEntry["kind"],
  page: { width: number; height: number },
): Box | null {
  const content = contentBox(blocks, { left: 36, top: 36, right: page.width - 36, bottom: page.height - 36 });
  const contentWidth = content.right - content.left;
  // A narrow caption sits in one column; a wide one belongs to a figure across the page.
  const wide = caption.box.right - caption.box.left > contentWidth * 0.55;
  const left = wide ? content.left : caption.box.left;
  const right = wide ? content.right : caption.box.right;
  const others = blocks.filter((b) => b !== caption && isBoundary(b) && overlaps(b.box, left, right));

  const above = () => {
    const edge = Math.max(content.top - PAD, ...others.filter((b) => b.box.bottom <= caption.box.top + 1).map((b) => b.box.bottom));
    return { left: left - PAD, right: right + PAD, top: edge + 1, bottom: caption.box.top - 1 };
  };
  const below = () => {
    const edge = Math.min(content.bottom + PAD, ...others.filter((b) => b.box.top >= caption.box.bottom - 1).map((b) => b.box.top));
    return { left: left - PAD, right: right + PAD, top: caption.box.bottom + 1, bottom: edge - 1 };
  };
  const tall = (box: Box) => box.bottom - box.top >= MIN_HEIGHT;
  const [first, second] = kind === "figure" ? [above(), below()] : [below(), above()];
  if (tall(first)) return first;
  if (tall(second)) return second;
  return null;
}

/** Every figure and table with its caption, in page order, each label once. */
export function findCaptions(pages: Block[][], sizes: Array<{ width: number; height: number }>): CaptionEntry[] {
  const found: CaptionEntry[] = [];
  const seen = new Set<string>();
  pages.forEach((blocks, index) => {
    for (const block of blocks) {
      if (block.kind === "equation") continue;
      const match = CAPTION.exec(block.text);
      if (!match) continue;
      const kind = match[1].toLowerCase().startsWith("t") ? "table" : "figure";
      const label = `${kind === "table" ? "Table" : "Figure"} ${match[2]}`;
      if (seen.has(label)) continue;
      const box = captionRegion(blocks, block, kind, sizes[index] ?? { width: 612, height: 792 });
      if (!box) continue;
      seen.add(label);
      // Two captions read as one block when they sit close together: keep only this one.
      const next = block.text.slice(1).search(NEXT_CAPTION);
      const caption = next === -1 ? block.text : block.text.slice(0, next + 1).trim();
      found.push({ kind, label, caption, page: index + 1, box });
    }
  });
  return found;
}

const NUMBER_AT_END = /\(\s*((?:[A-Z]\.)?\d{1,3}(?:\.\d{1,3})?[a-z]?)\s*\)\s*$/;

/** Display equations with their printed number. Unnumbered ones only when none is numbered. */
export function findEquations(pages: Block[][]): EquationEntry[] {
  const all: EquationEntry[] = [];
  pages.forEach((blocks, index) => {
    for (const block of blocks) {
      const text = block.text.trim();
      const number = NUMBER_AT_END.exec(text)?.[1] ?? null;
      // A numbered equation written with words (softmax, Attn) can read as a short paragraph.
      const numberedLine = number !== null && block.kind === "paragraph" && text.length <= 160 && /[=<>\u2264\u2265\u2248]/.test(text);
      if (block.kind !== "equation" && !numberedLine) continue;
      const width = block.box.right - block.box.left;
      // Stray symbols, axis labels and table cells also read as "equations": keep real ones.
      if (!number && (width < 60 || text.replace(/\s/g, "").length < 8)) continue;
      all.push({
        number,
        text,
        page: index + 1,
        box: {
          left: block.box.left - PAD,
          top: block.box.top - PAD,
          right: block.box.right + PAD,
          bottom: block.box.bottom + PAD,
        },
      });
    }
  });
  const numbered = all.filter((e) => e.number);
  return numbered.length ? numbered : all;
}

/** Shrink a region to the ink inside it (pixels of an RGBA image), keeping a little space. */
export function trimToInk(
  pixels: Uint8ClampedArray,
  width: number,
  region: { x: number; y: number; w: number; h: number },
  pad = 6,
): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = region.y; y < region.y + region.h; y += 1) {
    for (let x = region.x; x < region.x + region.w; x += 1) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] === 0) continue;
      const luminance = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      if (luminance < 235) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const x = Math.max(region.x, minX - pad);
  const y = Math.max(region.y, minY - pad);
  return {
    x,
    y,
    w: Math.min(region.x + region.w, maxX + pad + 1) - x,
    h: Math.min(region.y + region.h, maxY + pad + 1) - y,
  };
}
