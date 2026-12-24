import type { Box } from "./geometry";
import { isProse, type Block } from "./structure";

/**
 * Find a paper's figures and tables from its text structure, so the reader
 * can see them all in one place. Boxes are in PDF units at scale 1, from the top-left corner.
 */

export interface CaptionEntry {
  kind: "figure" | "table";
  /** "Figure 3", "Table 2" */
  label: string;
  caption: string;
  page: number;
  /**
   * Where the figure or table itself is, next to its caption. Null when the caption was found but
   * no region next to it could be told apart from the text, or when only a mention was found.
   */
  box: Box | null;
  /**
   * "caption": the printed caption was found. "mention": the text refers to it but its caption
   * could not be read (often a caption drawn inside an image); `page` is where it is first named.
   */
  source: "caption" | "mention";
  /** Where its caption is printed, when it was found. */
  captionBox?: Box;
}

const CAPTION = /^(fig(?:ure)?s?\.?|table)\s*((?:[A-Z]\.?)?\d+(?:\.\d+)?[a-z]?|[IVX]+)\s*[:.|\u2014-]\s*\S/i;
const NEXT_CAPTION = /\s(?:fig(?:ure)?\.?|table)\s*\d+[a-z]?\s*[:.]\s/i;
/** Space kept around a crop, in PDF units. */
const PAD = 4;
/** Figures and tables smaller than this (in PDF units) are probably a misread. */
const MIN_HEIGHT = 24;

/** The page's content area: where its text blocks are. */
export function contentBox(blocks: Block[], fallback: Box): Box {
  if (!blocks.length) return fallback;
  return {
    left: Math.min(...blocks.map((b) => b.box.left)),
    right: Math.max(...blocks.map((b) => b.box.right)),
    top: Math.min(...blocks.map((b) => b.box.top)),
    bottom: Math.max(...blocks.map((b) => b.box.bottom)),
  };
}

const overlaps = (a: Box, left: number, right: number) => a.left < right && a.right > left;

/** How much of the smaller box lies inside the other. */
function overlapShare(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (w <= 0 || h <= 0) return 0;
  const area = (box: Box) => (box.right - box.left) * (box.bottom - box.top);
  return (w * h) / Math.min(area(a), area(b));
}

const FUNCTION_WORDS = /\b(the|of|and|to|in|is|are|we|our|a|an|for|that|this|with|by|on|as|be|it|which|from)\b/gi;

/**
 * Body text or a heading: the edge of a figure. Plot labels, axis ticks and table headers are not,
 * even long ones ("Complexity per Layer Sequential Operations"): real sentences have function words.
 */
function isBoundary(block: Block): boolean {
  if (block.kind === "heading" || block.kind === "title") return true;
  return isProse(block.text) && (block.text.match(FUNCTION_WORDS)?.length ?? 0) >= 3;
}

/** Where body text sits on most pages, and whether the paper is set in two columns. */
export interface Layout {
  area: Box;
  twoColumns: boolean;
}

const median = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** The paper's usual text area, so a page whose top is all picture still gets its full height. */
export function documentLayout(pages: Block[][], sizes: Array<{ width: number; height: number }>): Layout | null {
  const boxes = pages
    .map((blocks, index) => {
      const size = sizes[index] ?? { width: 612, height: 792 };
      return blocks.length >= 3 ? contentBox(blocks, { left: 36, top: 36, right: size.width - 36, bottom: size.height - 36 }) : null;
    })
    .filter((box): box is Box => box !== null);
  if (!boxes.length) return null;
  const area = {
    left: median(boxes.map((b) => b.left)),
    right: median(boxes.map((b) => b.right)),
    top: median(boxes.map((b) => b.top)),
    bottom: median(boxes.map((b) => b.bottom)),
  };
  const width = area.right - area.left;
  const prose = pages.flat().filter((b) => b.kind === "paragraph" && isProse(b.text));
  const narrow = prose.filter((b) => b.box.right - b.box.left < width * 0.55).length;
  return { area, twoColumns: prose.length > 0 && narrow > prose.length / 2 };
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
  layout: Layout | null = null,
  /** Regions other captions on the page already claimed: a side that covers one is the wrong side. */
  taken: Box[] = [],
  /** Title, authors and affiliations on the first page: never part of a figure. */
  frontMatter: Block[] = [],
): Box | null {
  const own = contentBox(blocks, { left: 36, top: 36, right: page.width - 36, bottom: page.height - 36 });
  // A page that opens with a picture has no text above it: use the paper's usual margins.
  const content = layout
    ? {
        left: Math.min(own.left, layout.area.left),
        right: Math.max(own.right, layout.area.right),
        top: Math.min(own.top, layout.area.top),
        bottom: Math.max(own.bottom, layout.area.bottom),
      }
    : own;
  const contentWidth = content.right - content.left;
  // In two columns a narrow caption sits in one column; in one column every figure spans the page.
  // A narrow caption centred under its figure in a one-column paper still spans the page; one off
  // to a side labels one of two figures set side by side.
  const centred = Math.abs((caption.box.left + caption.box.right) / 2 - (content.left + content.right) / 2) < contentWidth * 0.1;
  const wide = caption.box.right - caption.box.left > contentWidth * 0.55 || (layout?.twoColumns === false && centred);
  const left = wide ? content.left : caption.box.left;
  const right = wide ? content.right : caption.box.right;
  const others = blocks.filter((b) => b !== caption && (isBoundary(b) || frontMatter.includes(b)) && overlaps(b.box, left, right));

  // Above a caption, a heading with no body text between it and the caption is a label inside the
  // figure ("Input-Input Layer5") or a section title the figure opens: either way, not an edge.
  const between = blocks.filter((b) => b !== caption && overlaps(b.box, left, right) && b.box.bottom <= caption.box.top + 1);
  const edgeAbove = (b: Block) => {
    if (b.kind !== "heading" && b.kind !== "title") return true;
    if (SECTION_HEADING.test(b.text) || frontMatter.includes(b)) return true;
    const next = between.filter((o) => o.box.top >= b.box.bottom - 1).sort((x, y) => x.box.top - y.box.top)[0];
    return next !== undefined && isBoundary(next) && next.kind === "paragraph";
  };
  const above = () => {
    const edge = Math.max(content.top - PAD, ...others.filter((b) => b.box.bottom <= caption.box.top + 1 && edgeAbove(b)).map((b) => b.box.bottom));
    return { left: left - PAD, right: right + PAD, top: edge + 1, bottom: caption.box.top - 1 };
  };
  const below = () => {
    const edge = Math.min(content.bottom + PAD, ...others.filter((b) => b.box.top >= caption.box.bottom - 1).map((b) => b.box.top));
    return { left: left - PAD, right: right + PAD, top: caption.box.bottom + 1, bottom: edge - 1 };
  };
  const tall = (box: Box) => box.bottom - box.top >= MIN_HEIGHT;
  const clashes = (box: Box) => taken.some((other) => overlapShare(box, other) > 0.5);
  // A table is mostly short text (cells), so its side is the one with more of it; ties go below.
  const cells = (box: Box) =>
    blocks.filter((b) => b !== caption && b.box.top >= box.top - 1 && b.box.bottom <= box.bottom + 1 && overlaps(b.box, box.left, box.right)).length;
  const up = above();
  const down = below();
  const [first, second] = kind === "figure" ? [up, down] : cells(up) > cells(down) ? [up, down] : [down, up];
  if (tall(first) && !clashes(first)) return first;
  if (tall(second) && !clashes(second)) return second;
  if (tall(first)) return first;
  if (tall(second)) return second;
  return null;
}

const LEADING_CELL = /^[\d.,%±\s]{1,12}(?=(?:fig(?:ure)?s?\.?|table)\s*\d)/i;
const SECTION_HEADING = /^((\d+(\.\d+)*)\.?|[IVX]+\.|[A-Z]\.)\s+\S|^(abstract|introduction|references|appendix)/i;

/** Everything on a first page above its Abstract or Introduction heading. */
function frontMatterOf(blocks: Block[]): Block[] {
  const start = blocks.find((b) => b.kind === "heading" && /^(abstract|(1|I)\.?\s+introduction)\b/i.test(b.text));
  return start ? blocks.filter((b) => b !== start && b.box.bottom <= start.box.top + 1) : [];
}

const MENTION = /\b(fig(?:ure)?s?\.?|tables?)\s*~?(\d+)\b/gi;

const labelFor = (kind: CaptionEntry["kind"], number: string) => `${kind === "table" ? "Table" : "Figure"} ${number}`;

/**
 * Every figure and table, in page order, each label once. A caption whose picture can't be cropped
 * keeps its page; a figure or table the text names but whose caption wasn't found is listed from
 * its first mention, so nothing the paper numbers goes missing without a word.
 */
export function findCaptions(pages: Block[][], sizes: Array<{ width: number; height: number }>): CaptionEntry[] {
  const layout = documentLayout(pages, sizes);
  const found: CaptionEntry[] = [];
  const byLabel = new Map<string, CaptionEntry>();
  pages.forEach((blocks, index) => {
    const size = sizes[index] ?? { width: 612, height: 792 };
    const here: Array<{ entry: CaptionEntry; block: Block }> = [];
    for (const block of blocks) {
      if (block.kind === "equation") continue;
      // A table's last cell can run into its caption below it: "25.03 Table 2. Top-1 error…".
      const text = block.text.replace(LEADING_CELL, "");
      const match = CAPTION.exec(text);
      if (!match) continue;
      const kind = match[1].toLowerCase().startsWith("t") ? "table" : "figure";
      const label = labelFor(kind, match[2]);
      if (byLabel.has(label)) continue;
      // Two captions read as one block when they sit close together: keep only this one.
      const next = text.slice(1).search(NEXT_CAPTION);
      const caption = next === -1 ? text : text.slice(0, next + 1).trim();
      const entry: CaptionEntry = { kind, label, caption, page: index + 1, box: null, source: "caption", captionBox: block.box };
      byLabel.set(label, entry);
      found.push(entry);
      here.push({ entry, block });
    }
    // Figures first (their side is the surer one), then tables avoid the regions figures took.
    const taken: Box[] = [];
    for (const { entry, block } of [...here.filter((h) => h.entry.kind === "figure"), ...here.filter((h) => h.entry.kind === "table")]) {
      entry.box = captionRegion(blocks, block, entry.kind, size, layout, taken, index === 0 ? frontMatterOf(blocks) : []);
      if (entry.box) taken.push(entry.box);
    }
  });
  pages.forEach((blocks, index) => {
    for (const block of blocks) {
      for (const match of block.text.matchAll(MENTION)) {
        const kind = match[1].toLowerCase().startsWith("t") ? "table" : "figure";
        const label = labelFor(kind, match[2]);
        if (byLabel.has(label) || Number(match[2]) > 40) continue;
        const entry: CaptionEntry = { kind, label, caption: "", page: index + 1, box: null, source: "mention" };
        byLabel.set(label, entry);
        found.push(entry);
      }
    }
  });
  // Figures, then tables, each in number order.
  const number = (e: CaptionEntry) => Number.parseFloat(e.label.replace(/^\D+/, "")) || 0;
  return found.sort((a, b) => (a.kind === b.kind ? number(a) - number(b) : a.kind === "figure" ? -1 : 1));
}

/** Labels the numbering skips: "Figure 1" when Figures 2 to 5 were found. */
export function missingLabels(entries: CaptionEntry[]): string[] {
  const missing: string[] = [];
  for (const kind of ["figure", "table"] as const) {
    const numbers = new Set(entries.filter((e) => e.kind === kind).map((e) => Number(e.label.replace(/^\D+/, ""))).filter(Number.isInteger));
    const highest = Math.max(0, ...numbers);
    for (let n = 1; n < highest; n += 1) if (!numbers.has(n)) missing.push(labelFor(kind, String(n)));
  }
  return missing;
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

/**
 * Wipe the ink that belongs to what is next to a region rather than to the region: every joined
 * piece of ink (a letter, a bracket) whose middle lies above or below it. A tall bracket that
 * reaches a little outside is one piece with its middle inside, so it stays whole, while the feet
 * of the line of text above go. `pixels` is a cut-out of `width` that holds the region, from row
 * `top` to row `bottom`, and some space around it.
 */
export function wipeNeighbours(pixels: Uint8ClampedArray, width: number, top: number, bottom: number): void {
  const count = pixels.length / 4;
  const inked = (at: number) =>
    pixels[at * 4 + 3] > 0 && 0.299 * pixels[at * 4] + 0.587 * pixels[at * 4 + 1] + 0.114 * pixels[at * 4 + 2] < 250;
  const seen = new Uint8Array(count);
  for (let start = 0; start < count; start += 1) {
    if (seen[start] || !inked(start)) continue;
    seen[start] = 1;
    const piece = [start];
    let first = Math.floor(start / width);
    let last = first;
    for (let next = 0; next < piece.length; next += 1) {
      const y = Math.floor(piece[next] / width);
      const x = piece[next] % width;
      first = Math.min(first, y);
      last = Math.max(last, y);
      for (let ny = Math.max(0, y - 1); ny <= y + 1 && ny * width < count; ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= x + 1 && nx < width; nx += 1) {
          const at = ny * width + nx;
          if (seen[at] || !inked(at)) continue;
          seen[at] = 1;
          piece.push(at);
        }
      }
    }
    // One that runs off the cut-out belongs to something further on, wherever its middle seems to be.
    const runsOff = (first === 0 && top > 0) || (last === count / width - 1 && bottom < last);
    const middle = (first + last) / 2;
    if (!runsOff && middle >= top && middle <= bottom) continue;
    for (const at of piece) pixels[at * 4] = pixels[at * 4 + 1] = pixels[at * 4 + 2] = 255;
  }
}
