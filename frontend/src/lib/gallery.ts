import type { Box } from "./geometry";
import { isProse, numberedEquation, type Block } from "./structure";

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
  /** The exact region, once the page is drawn and it is known where it has graphics. */
  refine?: (graphics: Box[]) => Box | null;
  /** Body text and captions on its page, which are not graphics. */
  text?: Box[];
}

/** Some papers print no mark after the number: "Figure 3 Per-token loss". In a sentence a small letter follows. */
const UNMARKED = /^(Fig(?:ure)?\.?|FIG(?:URE)?\.?|Table|TABLE)\s*((?:[A-Z]\.?)?\d+(?:\.\d+){0,2})\s+(?=[A-Z][A-Za-z-]*[\s:,])/;
/** "Figure 7" on a line of its own. */
const BARE = /^(Fig(?:ure)?\.?|FIG(?:URE)?\.?|Table|TABLE)\s*((?:[A-Z]\.?)?[1-9]\d*(?:\.\d+){0,2})[.:]?$/;
const CAPTION = /^(fig(?:ure)?s?\.?|table)\s*((?:[A-Z]\.?)?[1-9]\d*(?:\.\d+){0,2}[a-z]?|[IVX]+)\s*(?:(?:[:|\u2014-]|j(?=\s))\s*\S|\.(?!\d)\s*\S)/i;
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

/** How much of the smaller box lies inside the other. */
function overlapShare(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (w <= 0 || h <= 0) return 0;
  const area = (box: Box) => (box.right - box.left) * (box.bottom - box.top);
  return (w * h) / Math.min(area(a), area(b));
}

const SUBCAPTION = /^\(?[a-z]\)\s/i;
/** Program listings have sentences too, in their comments. */
const CODE = /\bdef \w+\(|\breturn\b|:param\b|[=!]=|\w\(\)|;$|[{}]|\+=|"""/g;
const FUNCTION_WORDS = /\b(the|of|and|to|in|is|are|we|our|a|an|for|that|this|with|by|on|as|be|it|which|from)\b/gi;

/**
 * Body text or a heading: the edge of a figure. Plot labels, axis ticks and table headers are not,
 * even long ones ("Complexity per Layer Sequential Operations"): real sentences have function words.
 */
function isBoundary(block: Block): boolean {
  if (block.kind === "heading" || block.kind === "title") return true;
  if (block.kind === "equation") return numberedEquation(block.text);
  // "(b) Kernelized Stein objective": the caption of a part belongs to the figure.
  if (SUBCAPTION.test(block.text) && block.box.bottom - block.box.top < 45) return false;
  const joining = block.text.match(FUNCTION_WORDS)?.length ?? 0;
  const share = joining / (block.text.match(/[A-Za-z]+/g)?.length ?? 1);
  if ((block.text.match(CODE)?.length ?? 0) >= 3 && share < 0.25) return false;
  // A paragraph full of symbols is still a paragraph.
  return (isProse(block.text) && joining >= 3) || (block.text.length >= 60 && joining >= 6 && share > 0.25);
}

/** Its lines, each reaching down to the next: a paragraph a picture is set into is not one box. */
function linesOf(block: Block): Box[] {
  const lines = block.lines ?? [];
  if (lines.length < 2) return [block.box];
  return lines.map((line, index) => {
    const next = lines[index + 1];
    return next && next.top > line.top && next.top - line.bottom < 8 ? { ...line, bottom: Math.max(line.bottom, next.top) } : line;
  });
}

/** Where body text sits on most pages, and whether the paper is set in two columns. */
export interface Layout {
  area: Box;
  twoColumns: boolean;
  /** The height of a line of body text. */
  line?: number;
}

const median = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** The paper's usual text area, so a page whose top is all picture still gets its full height. */
function documentLayout(pages: Block[][], sizes: Array<{ width: number; height: number }>): Layout | null {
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
  const heights = prose.flatMap((b) => (b.lines ?? []).map((l) => l.bottom - l.top));
  return { area, twoColumns: prose.length > 0 && narrow > prose.length / 2, line: heights.length ? median(heights) : undefined };
}

export interface PageContext {
  blocks: Block[];
  page: { width: number; height: number };
  layout?: Layout | null;
  /** Every caption block on the page: another one is always the edge of a figure. */
  captions?: Block[];
  /** Title, authors and affiliations, page headers and footers: never part of a figure. */
  outside?: Block[];
  /** Side of the caption tables are on in this paper. */
  tableSide?: "above" | "below";
  /** Where the page has ink that isn't body text: pictures, rules, frames, and small labels. */
  graphics?: Box[];
}

const kindOf = (caption: Block): CaptionEntry["kind"] => (/^[\W\d]*t/i.test(caption.text) ? "table" : "figure");
const middleX = (box: Box) => (box.left + box.right) / 2;
const middleY = (box: Box) => (box.top + box.bottom) / 2;
const isPicture = (box: Box) => box.bottom - box.top >= 28 && box.right - box.left >= 28;
const isRule = (box: Box) => box.bottom - box.top <= 6 && box.right - box.left >= 60;

/** Prose that is part of a figure or table after all: in a frame, or between a table's rules. */
function framed(block: Block, graphics: Box[], hard: Block[], size: { width: number; height: number }): boolean {
  const { left, right, top, bottom } = block.box;
  const inside = (box: Box) => box.left <= left + 2 && box.right >= right - 2 && box.top <= top + 3 && box.bottom >= bottom - 3;
  if (graphics.some((g) => isPicture(g) && inside(g) && (g.right - g.left) * (g.bottom - g.top) < size.width * size.height * 0.85)) return true;
  const over = graphics.filter((g) => isRule(g) && g.bottom <= top + 3 && g.left <= left + 2 && g.right >= right - 2);
  const under = graphics.filter((g) => isRule(g) && g.top >= bottom - 3 && g.left <= left + 2 && g.right >= right - 2);
  return over.some((a) =>
    under.some(
      (b) =>
        Math.abs(a.left - b.left) < 5 &&
        Math.abs(a.right - b.right) < 5 &&
        !hard.some((h) => h.box.top >= a.top - 1 && h.box.top <= b.top && overlaps(h.box, a.left, a.right)),
    ),
  );
}

/** A table's caption without the table's first row, which can be set as close as the caption's lines. */
function withoutHeader(caption: Block, graphics: Box[]): Block {
  const { left, right, top, bottom } = caption.box;
  const rules = graphics.filter((g) => isRule(g) && g.right - g.left > (right - left) * 0.5 && overlaps(g, left, right) && g.top > top + 7 && g.bottom < bottom + 1);
  if (!rules.length) return caption;
  return { ...caption, box: { ...caption.box, bottom: Math.min(...rules.map((g) => g.top)) - 1 } };
}

/** The short line over the footnotes of a page. */
function opensFootnotes(rule: Box, blocks: Block[], page: { height: number }, columnWidth: number): boolean {
  if (!isRule(rule) || rule.right - rule.left > columnWidth * 0.55 || rule.top < page.height * 0.5) return false;
  const under = blocks.filter((b) => b.box.top > rule.top - 2 && b.box.left < rule.right && b.box.right > rule.left);
  const first = under.sort((a, b) => a.box.top - b.box.top)[0];
  return first !== undefined && first.box.top - rule.bottom < 14 && first.box.left > rule.left - 3 && first.box.left < rule.left + 20 && /^(\d{1,2}|[*\u2217\u2020\u2021\u00a7])\.?\s?[A-Za-z(]/.test(first.text);
}

interface Span {
  left: number;
  right: number;
}

/** Sentences that belong to a picture: in its frame, printed under one of several pictures, or a remark next to a plot. */
function partOfPicture(block: Block, graphics: Box[], hard: Block[], size: { width: number; height: number }, columnWidth: number): boolean {
  if (framed(block, graphics, hard, size)) return true;
  const { left, right, top, bottom } = block.box;
  const pictures = graphics.filter(isPicture);
  if (SUBCAPTION.test(block.text) && right - left < size.width * 0.45 && graphics.some((g) => (isPicture(g) || isRule(g)) && overlaps(g, left, right) && top - g.bottom > -4 && top - g.bottom < 16)) return true;
  // Under a row of pictures and before the next row or the caption: what each of them shows.
  const caption = hard[hard.length - 1];
  const starts = [caption.box, ...pictures].filter((g) => overlaps(g, left, right) && g.top >= bottom - 3).map((g) => g.top - bottom);
  const above = pictures.filter((g) => overlaps(g, left, right) && top - g.bottom > -4 && top - g.bottom < 20);
  const covered = above.reduce((sum, g) => sum + Math.min(g.right, right) - Math.max(g.left, left), 0);
  if (kindOf(caption) === "figure" && bottom - top < 75 && caption.box.top - bottom > -3 && caption.box.top - bottom < 18 && covered > (right - left) * 0.3) return true;
  if (bottom - top < 34 && Math.min(...starts) < 22 && pictures.some((g) => g.left <= left + 8 && g.right >= right - 8 && top - g.bottom > -4 && top - g.bottom < 12)) return true;
  if (right - left > columnWidth * 0.45) return false;
  return pictures.some(
    (g) =>
      (g.left <= left + 8 && g.right >= right - 8 && g.bottom <= top + 3 && top - g.bottom < 12) ||
      (g.top <= top + 6 && g.bottom >= bottom - 6 && (g.right <= left + 3 || g.left >= right - 3) && Math.min(Math.abs(left - g.right), Math.abs(g.left - right)) < 30),
  );
}

/** The column a caption is in, or the whole width, narrowed by what is set beside the caption. */
function captionSpan(caption: Block, content: Box, layout: Layout | null, text: Block[], captions: Block[], graphics: Box[] = []): Span {
  let { left, right } = content;
  const middle = layout ? middleX(layout.area) : middleX(content);
  if (layout?.twoColumns) {
    if (caption.box.right < middle + 8) right = middle - 4;
    else if (caption.box.left > middle - 8) left = middle + 4;
  }
  for (const other of text) {
    if (Math.min(other.box.bottom, caption.box.bottom) - Math.max(other.box.top, caption.box.top) < 4) continue;
    if (other.box.left >= caption.box.right - 2) right = Math.min(right, (other.box.left + caption.box.right) / 2);
    else if (other.box.right <= caption.box.left + 2) left = Math.max(left, (other.box.right + caption.box.left) / 2);
  }
  // A caption to the side, about as high up, is that of a figure set next to this one.
  for (const other of captions) {
    if (other === caption || other.box.top > caption.box.bottom + 60 || other.box.bottom < caption.box.top - 60) continue;
    if (other.box.left >= caption.box.right - 2) right = Math.min(right, borderBetween(caption.box, other.box, graphics));
    else if (other.box.right <= caption.box.left + 2) left = Math.max(left, borderBetween(other.box, caption.box, graphics));
  }
  return { left: Math.min(left, caption.box.left), right: Math.max(right, caption.box.right) };
}

/** Where one of two figures side by side ends and the next begins, from their captions and what is drawn. */
function borderBetween(first: Box, second: Box, graphics: Box[]): number {
  const over = (g: Box, x: number) => g.left <= x && g.right >= x;
  const [a, b] = [middleX(first), middleX(second)];
  graphics = graphics.filter((g) => isPicture(g) || isRule(g));
  const end = Math.max(first.right, ...graphics.filter((g) => over(g, a) && !over(g, b)).map((g) => g.right));
  const start = Math.min(second.left, ...graphics.filter((g) => over(g, b) && !over(g, a)).map((g) => g.left));
  return end <= start + 3 ? (end + start) / 2 : (first.right + second.left) / 2;
}

/**
 * The region a caption labels: above it for a figure, on the paper's usual side for a table, and
 * elsewhere when that side is empty. From the text alone this is a good guess; with `graphics`,
 * known once the page is drawn, it is checked against what is really there.
 */
export function captionRegion(printed: Block, kind: CaptionEntry["kind"], context: PageContext): Box | null {
  const caption = kind === "table" ? withoutHeader(printed, context.graphics ?? []) : printed;
  const { blocks, page, layout = null, captions = [], outside = [], tableSide = "below" } = context;
  // The line under a page's header goes with the header.
  const underHeader = (g: Box) => isRule(g) && g.top < page.height * 0.13 && outside.some((b) => g.top - b.box.bottom > -4 && g.top - b.box.bottom < 8);
  const graphics = context.graphics?.filter((g) => !underHeader(g));
  const inner = blocks.filter((b) => !outside.includes(b));
  const own = contentBox(inner, { left: 36, top: 36, right: page.width - 36, bottom: page.height - 36 });
  // A page that opens with a picture has no text above it: use the paper's usual margins.
  const content = layout
    ? {
        left: Math.min(own.left, layout.area.left),
        right: Math.max(own.right, layout.area.right),
        top: Math.min(own.top, layout.area.top),
        bottom: Math.max(own.bottom, layout.area.bottom),
      }
    : own;
  const hard = blocks.filter((b) => b !== printed && (captions.includes(b) || outside.includes(b)));
  // Numbered labels in a row ("1. Input image", "2. Extract regions") are the steps of a picture.
  const inRow = (b: Block) => blocks.some((o) => o !== b && o.kind === "heading" && /^\d/.test(o.text) && Math.abs(o.box.top - b.box.top) < 3 && Math.abs(o.box.left - b.box.right) < 60);
  // So are the numbered rows of a table, one under the other.
  const counts = (b: Block) => {
    const number = Number(/^(\d+)\s/.exec(b.text)?.[1] ?? NaN);
    return blocks.some((o) => o !== b && Math.abs(o.box.left - b.box.left) < 4 && Math.abs(o.box.top - b.box.top) < 45 && [0, 1, 2].includes(Math.abs(Number(/^(\d+)\s/.exec(o.text)?.[1] ?? NaN) - number)));
  };
  const steps = (b: Block) => /^\d/.test(b.text) && (inRow(b) || counts(b));
  const sectionStarts = (b: Block) => isSectionHeading(b, layout) && !steps(b);
  // The short end of a paragraph, over a figure: "of labels benefits more from training longer."
  const ends = (b: Block) => kind === "figure" && !SUBCAPTION.test(b.text) && !!layout && /[a-z)]\.$/.test(b.text) && /^\S+( \S+){4}/.test(b.text) && [layout.area.left, middleX(layout.area)].some((x) => b.box.left > x - 4 && b.box.left < x + 12);
  const columnWidth = (content.right - content.left) * (layout?.twoColumns ? 0.48 : 1);
  const bodyBlocks = blocks.filter(
    (b) => b !== caption && !hard.includes(b) && (isBoundary(b) || ends(b)) && !(b.kind === "heading" && steps(b)) && !(graphics && !sectionStarts(b) && partOfPicture(b, graphics, [...hard, caption], page, columnWidth)),
  );
  // Line by line, because text can run around a picture.
  const body = bodyBlocks.flatMap((b) => (b.kind === "paragraph" ? linesOf(b).filter((box) => !graphics || !framed({ ...b, box }, graphics, [...hard, caption], page)).map((box) => ({ ...b, box })) : [b]));
  const prose = body.filter((b) => b.kind !== "heading" && b.kind !== "title");
  let span = captionSpan(caption, content, layout, [...outside, ...prose], captions, graphics);
  // Two figures side by side share a row, and their captions say where one ends.
  const limits = captionSpan(caption, { left: 0, right: page.width, top: 0, bottom: page.height }, null, [], captions, graphics);

  const regionsFor = ({ left, right }: Span) => {
    const across = (b: { box: Box }) => overlaps(b.box, left + 3, right - 3);
    const between = blocks.filter((b) => b !== caption && across(b) && b.box.bottom <= caption.box.top + 1);
    const edges = [...hard, ...body].filter(across);
    // Above a caption, a heading with no body text between it and the caption is a label inside
    // the figure ("Input-Input Layer5") or a section title the figure opens: only the second ends it.
    const edgeAbove = (b: Block) => {
      if (hard.includes(b) || prose.includes(b) || sectionStarts(b)) return true;
      const next = between.filter((o) => o.box.top >= b.box.bottom - 1).sort((x, y) => x.box.top - y.box.top)[0];
      return next !== undefined && next.kind !== "heading" && bodyBlocks.includes(next);
    };
    // Under a caption, one can be the first row of a table ("Approach").
    const edgeBelow = (b: Block) => {
      if (hard.includes(b) || prose.includes(b) || sectionStarts(b)) return true;
      const next = blocks.filter((o) => o !== b && across(o) && o.box.top >= b.box.bottom - 1).sort((x, y) => x.box.top - y.box.top)[0];
      return next !== undefined && next.kind !== "heading" && bodyBlocks.includes(next);
    };
    const pictures = (graphics ?? []).filter((g) => isPicture(g) && overlaps(g, left, right));
    let top = content.top - PAD;
    let bottom = content.bottom + PAD;
    // A picture may start a little higher than the text usually does, or end a little lower.
    for (const g of pictures) {
      if (!outside.some((b) => overlapShare(b.box, g) > 0)) {
        top = Math.min(top, g.top - 1);
        bottom = Math.max(bottom, g.bottom + 1);
      }
    }
    const up = Math.max(top, ...edges.filter((b) => b.box.bottom <= caption.box.top + 3 && edgeAbove(b)).map((b) => b.box.bottom + 1));
    const down = Math.min(bottom, ...edges.filter((b) => b.box.top >= caption.box.bottom - 3 && edgeBelow(b)).map((b) => b.box.top - 1));
    const footnotes = (graphics ?? []).filter((g) => opensFootnotes(g, blocks, page, columnWidth) && overlaps(g, left, right) && g.top > caption.box.bottom);
    const sides = { left: Math.max(left - PAD, limits.left), right: Math.min(right + PAD, limits.right) };
    return {
      above: { ...sides, top: up, bottom: caption.box.top - 1 },
      below: { ...sides, top: caption.box.bottom + 1, bottom: Math.min(down, ...footnotes.map((g) => g.top - 1)) },
    };
  };

  const within = (box: Box, region: Box) =>
    middleY(box) > region.top && middleY(box) < region.bottom && middleX(box) > region.left && middleX(box) < region.right;
  const labels = blocks.filter((b) => b !== caption && !hard.includes(b) && !bodyBlocks.includes(b));
  /** How sure it is that a region holds something: 0 is empty, 2 a picture (or a table's cells). */
  const holds = (region: Box): number => {
    if (region.bottom - region.top < (graphics ? 14 : MIN_HEIGHT)) return 0;
    const cells = labels.filter((b) => within(b.box, region)).length;
    if (!graphics) return kind === "figure" ? 2 : cells >= 2 ? 2 : 1;
    const drawn = graphics.filter((g) => within(g, region));
    if (!drawn.length) return 0;
    const plain = (g: Box) => labels.some((b) => overlapShare(b.box, g) > 0.3);
    const strip = (g: Box) => g.bottom - g.top >= 10 && g.right - g.left >= 20 && !plain(g);
    if (drawn.some((g) => isPicture(g) || strip(g))) return 2;
    // One line by itself is the edge of the page's header, not a figure.
    const rules = drawn.filter(isRule).map(middleY);
    return rules.length && (kind === "table" || Math.max(...rules) - Math.min(...rules) > 14) ? 2 : 1;
  };

  const whole = span;
  // A figure the text runs around: the paragraphs beside it are wider than they look from its caption.
  if (graphics && holds(regionsFor(span).above) < 2 && holds(regionsFor(span).below) < 2) {
    const near = prose.filter((b) => b.box.bottom > caption.box.top - 60 && b.box.top < caption.box.bottom + 60);
    const left = Math.max(span.left, ...near.filter((b) => b.box.right <= caption.box.left + 2).map((b) => b.box.right));
    const right = Math.min(span.right, ...near.filter((b) => b.box.left >= caption.box.right - 2).map((b) => b.box.left));
    if (left > span.left || right < span.right) span = { left, right };
  }
  const order = (kind === "figure" ? "above" : tableSide) === "above" ? (["above", "below"] as const) : (["below", "above"] as const);
  const regions = regionsFor(span);
  const scores = order.map((side) => holds(regions[side]));
  // What is on the other side may be the next caption's, and that one's picture on its other side.
  const next = (side: "above" | "below") =>
    captions.find(
      (c) =>
        c !== printed &&
        kindOf(c) === kind &&
        overlaps(c.box, span.left, span.right) &&
        Math.abs(side === "below" ? c.box.top - 1 - regions.below.bottom : c.box.bottom + 1 - regions.above.top) < 3,
    );
  const beyond = (c: Block, side: "above" | "below") => {
    const edges = [...hard, ...body].filter((b) => b !== c && overlaps(b.box, span.left + 3, span.right - 3));
    return side === "below"
      ? { ...span, top: c.box.bottom + 1, bottom: Math.min(content.bottom, ...edges.filter((b) => b.box.top >= c.box.bottom).map((b) => b.box.top - 1)) }
      : { ...span, bottom: c.box.top - 1, top: Math.max(content.top, ...edges.filter((b) => b.box.bottom <= c.box.top).map((b) => b.box.bottom + 1)) };
  };
  const [first, second] = order;
  const after = next(second);
  const before = next(first);
  if (after && !(graphics && scores[0] === 0 && holds(beyond(after, second)) === 2)) scores[1] = 0;
  const given = graphics && before && scores[1] === 2 && holds(beyond(before, first)) === 0;
  const side: "above" | "below" = given || scores[1] > scores[0] ? second : first;
  let region = regions[side];
  // Some captions are set beside their figure, which may start a little higher.
  const level = (g: Box) =>
    isPicture(g) &&
    ((g.top < caption.box.top - 10 && g.bottom > caption.box.top + 20) || Math.min(g.bottom, caption.box.bottom) - Math.max(g.top, caption.box.top) > Math.max(40, (caption.box.bottom - caption.box.top) * 0.6)) && (g.right < caption.box.left + 2 || g.left > caption.box.right - 2) && g.right > whole.left && g.left < whole.right;
  if (graphics && (Math.max(...scores) < 2 || (kind === "figure" && graphics.some(level)))) {
    const edges = [...hard, ...body.filter((b) => b.kind !== "heading" || sectionStarts(b))];
    // In a paper of two columns, a figure can still be as wide as the page with its caption to the side.
    const wide = captionSpan(caption, content, null, [...outside, ...prose], captions, graphics);
    const beside = besideCaption(caption, kind, whole, edges, graphics) ?? (Math.max(...scores) < 2 ? besideCaption(caption, kind, wide, edges, graphics) : null);
    if (beside) {
      // More of it can be above the caption.
      const { top, bottom } = regions.above;
      const over = graphics.filter((g) => isPicture(g) && !level(g) && g.bottom < caption.box.top + 5 && middleY(g) > top && middleY(g) < bottom && g.right > whole.left && g.left < whole.right);
      const all = [beside, ...over];
      return {
        left: Math.min(...all.map((b) => b.left)),
        right: Math.max(...all.map((b) => b.right)),
        top: Math.min(...all.map((b) => b.top)),
        bottom: Math.max(...all.map((b) => b.bottom)),
      };
    }
  }
  if (Math.max(...scores) === 0) return null;
  if (!graphics) return region;

  // What is drawn may be wider than its caption's column. Take it in whole, unless that reaches text.
  for (let round = 0; round < 3; round += 1) {
    const crossing = graphics.filter(
      (g) => g.top < region.bottom && g.bottom > region.top && middleY(g) > region.top && middleY(g) < region.bottom && overlaps(g, region.left, region.right),
    );
    const left = Math.max(limits.left, Math.min(span.left, ...crossing.map((g) => g.left)));
    const right = Math.min(limits.right, Math.max(span.right, ...crossing.map((g) => g.right)));
    if (left >= span.left - 1 && right <= span.right + 1) break;
    const wider = regionsFor({ left, right })[side];
    if (wider.bottom - wider.top < (region.bottom - region.top) * 0.7) break;
    span = { left, right };
    region = wider;
  }
  // The lowest label can reach a little into the caption's first line.
  const touching = graphics.filter((g) => overlaps(g, region.left, region.right) && middleY(g) > region.top && middleY(g) < region.bottom);
  if (side === "above") region = { ...region, bottom: Math.max(region.bottom, ...touching.map((g) => Math.min(g.bottom, region.bottom + 4))) };
  // Text the figure is set into: its longest line may reach further than those beside the caption.
  for (const { box } of prose) {
    if (middleY(box) < region.top || middleY(box) > region.bottom) continue;
    if (box.right <= caption.box.left + 1) region = { ...region, left: Math.max(region.left, box.right + 1) };
    else if (box.left >= caption.box.right - 1) region = { ...region, right: Math.min(region.right, box.left - 1) };
  }
  region = shareWithNeighbour(region, side, caption, captions, blocks, graphics, kind, tableSide);
  return dropStrays(region, side, kind, graphics);
}

/** A picture to the left or right of its caption, in the same column. */
function besideCaption(caption: Block, kind: CaptionEntry["kind"], span: Span, edges: Block[], graphics: Box[]): Box | null {
  const sides = [
    { left: span.left - PAD, right: caption.box.left - 2 },
    { left: caption.box.right + 2, right: span.right + PAD },
  ];
  for (const { left, right } of sides) {
    if (right - left < 40) continue;
    const near = edges.filter((b) => overlaps(b.box, left + 3, right - 3));
    const top = Math.max(0, ...near.filter((b) => b.box.bottom <= middleY(caption.box)).map((b) => b.box.bottom + 1));
    const bottom = Math.min(Infinity, ...near.filter((b) => b.box.top > middleY(caption.box)).map((b) => b.box.top - 1));
    const drawn = graphics.filter((g) => middleX(g) > left && middleX(g) < right && middleY(g) > top && middleY(g) < bottom);
    const main = drawn.filter((g) => (isPicture(g) || (kind === "table" && isRule(g))) && g.top < caption.box.bottom && g.bottom > caption.box.top);
    if (!main.length) continue;
    const outer = left < caption.box.left;
    const box = {
      left: outer ? Math.min(left, ...main.map((g) => g.left - PAD)) : left,
      right: outer ? right : Math.max(right, ...main.map((g) => g.right + PAD)),
      top: Math.min(...main.map((g) => g.top)),
      bottom: Math.max(...main.map((g) => g.bottom)),
    };
    for (const g of drawn) {
      if (g.bottom < box.top - 14 || g.top > box.bottom + 14) continue;
      box.top = Math.min(box.top, g.top);
      box.bottom = Math.max(box.bottom, g.bottom);
    }
    return { ...box, top: box.top - 1, bottom: box.bottom + 1 };
  }
  return null;
}

/** The empty stretches of a region, from top to bottom. */
function gapsIn(region: Box, graphics: Box[]): Array<{ top: number; bottom: number }> {
  const drawn = graphics
    .filter((g) => overlaps(g, region.left, region.right) && middleY(g) > region.top && middleY(g) < region.bottom)
    .sort((a, b) => a.top - b.top);
  const gaps: Array<{ top: number; bottom: number }> = [];
  let end: number | null = null;
  for (const g of drawn) {
    if (end !== null && g.top > end) gaps.push({ top: end, bottom: g.top });
    end = Math.max(end ?? 0, g.bottom);
  }
  return gaps;
}

/**
 * A table under its caption and then a figure over its own share one stretch between the two
 * captions: each gets its side of the widest gap.
 */
function shareWithNeighbour(
  region: Box,
  side: "above" | "below",
  caption: Block,
  captions: Block[],
  blocks: Block[],
  graphics: Box[],
  kind: CaptionEntry["kind"],
  tableSide: "above" | "below",
): Box {
  const edge = side === "above" ? region.top : region.bottom;
  const neighbour = captions.find((c) => c !== caption && blocks.includes(c) && Math.abs((side === "above" ? c.box.bottom + 1 : c.box.top - 1) - edge) < 2);
  if (!neighbour) return region;
  const other = kindOf(neighbour);
  const claims = (other === "figure" ? "above" : tableSide) !== side;
  if (!claims || other === kind) return region;
  const widest = gapsIn(region, graphics).sort((a, b) => b.bottom - b.top - (a.bottom - a.top))[0];
  if (!widest || widest.bottom - widest.top < 8) return region;
  const middle = (widest.top + widest.bottom) / 2;
  return side === "above" ? { ...region, top: middle } : { ...region, bottom: middle };
}

/** Leave out stray lines of text far from the picture: the short end of a paragraph, say. */
function dropStrays(region: Box, side: "above" | "below", kind: CaptionEntry["kind"], graphics: Box[]): Box {
  const drawn = graphics.filter((g) => overlaps(g, region.left, region.right) && middleY(g) > region.top && middleY(g) < region.bottom);
  const main = drawn.filter((g) => isPicture(g) || isRule(g));
  if (!main.length) return region;
  const first = Math.min(...main.map((g) => g.top));
  const last = Math.max(...main.map((g) => g.bottom));
  const gaps = gapsIn(region, graphics).filter((gap) => gap.bottom - gap.top > (kind === "table" ? 9 : 14));
  if (side === "above") {
    const gap = gaps.filter((each) => each.bottom <= first + 1).pop();
    return gap ? { ...region, top: gap.bottom - 2 } : region;
  }
  const gap = gaps.find((each) => each.top >= last - 1);
  return gap ? { ...region, bottom: gap.top + 2 } : region;
}

const LEADING_CELL = /^[\d.,%±\s]{1,12}(?=(?:fig(?:ure)?s?\.?|table)\s*\d)/i;
const SECTION_WORD = /^(abstract|introduction|references|appendix)\b/i;

/**
 * "3 Method", "C. Results", not the numbers along an axis ("200 400 600 Epoch"), which can also
 * run into its title ("1 Linear interpolation factor") but start away from the column's edge.
 */
function isSectionHeading(block: Block, layout: Layout | null): boolean {
  const starts = layout?.twoColumns ? [layout.area.left, middleX(layout.area)] : layout ? [layout.area.left] : [];
  // Labels in a picture and rows of a table are numbered too, in smaller letters.
  const small = layout?.line !== undefined && block.lines?.[0] !== undefined && block.lines[0].bottom - block.lines[0].top < layout.line * 0.8;
  if (small && !SECTION_WORD.test(block.text)) return false;
  const atEdge = starts.some((x) => block.box.left > x - 6 && block.box.left < x + 20);
  if (atEdge && block.box.bottom - block.box.top < 18 && /^[A-Z](\.\d+)*\.?\s+[A-Z][a-z]+/.test(block.text)) return true;
  if (block.kind !== "heading") return false;
  if (SECTION_WORD.test(block.text)) return true;
  if (/^([IVX]+\.|[A-Z]\.)\s+[A-Z]/.test(block.text)) return true;
  if (!/^([1-9]\d?(\.\d+)*|[A-Z](\.\d+)+)\.?\s+[^\d\s]/.test(block.text)) return false;
  return !layout || atEdge;
}

/** Everything on a first page above its Abstract or Introduction heading. */
function frontMatterOf(blocks: Block[]): Block[] {
  const start = blocks.find((b) => b.kind === "heading" && /^(abstract|(1|I)\.?\s+introduction)\b/i.test(b.text));
  if (!start) return [];
  const above = blocks.filter((b) => b !== start && b.box.bottom <= start.box.top + 1);
  // A picture can open the other column, level with the abstract, under the names of the authors.
  const captions = above.filter((b) => CAPTION.test(b.text));
  const across = above.filter((b) => !captions.includes(b) && b.box.left < start.box.left - 30 && b.box.right > start.box.right + 30);
  const names = Math.max(0, ...across.map((b) => b.box.bottom));
  // One across the page can stand between the names and the abstract.
  const under = captions.find((b) => b.box.top > names && b.box.left < start.box.left && b.box.right > start.box.right + 60);
  if (under) {
    const people = above.filter((b) => b.box.bottom < under.box.top && /[a-z][\d*\u2217\u2020\u2021](?:[\s,]|$)|^\d\s?[A-Z][a-z]|@|universit|institut|laborator/i.test(b.text));
    const last = Math.max(names, ...people.map((b) => b.box.bottom));
    return above.filter((b) => b.box.bottom <= last || b.box.top > under.box.bottom);
  }
  return above.filter((b) => !(across.length && b.box.top > names && b.box.left > start.box.right + 60));
}

const PAGE_NUMBER = /^(?:page\s*)?[-\u2013\u2014\s]*\d{1,4}[-\u2013\u2014\s]*$/i;

/** Page headers and footers: the same words (page numbers aside) at the same height on several pages. */
function runningHeads(pages: Block[][]): Set<Block> {
  const keyOf = (block: Block) => `${block.text.replace(/\d+/g, "#")}@${Math.round(block.box.top / 4)}`;
  const seen = new Map<string, number>();
  for (const blocks of pages) {
    const short = blocks.filter((block) => block.box.bottom - block.box.top <= 30);
    for (const key of new Set(short.map(keyOf))) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const enough = Math.max(3, pages.length * 0.2);
  const heads = new Set<Block>();
  // A header that names the section changes too often for that, but not its place: one line, set apart.
  const alone = pages.map((blocks) => {
    const first = Math.min(...blocks.map((b) => b.box.top));
    const row = blocks.filter((b) => b.box.top < first + 4);
    const rest = blocks.filter((b) => !row.includes(b));
    const bottom = Math.max(...row.map((b) => b.box.bottom));
    return row.every((b) => b.box.bottom - b.box.top < 18) && rest.length && Math.min(...rest.map((b) => b.box.top)) - bottom > 7 ? row : [];
  });
  const places = alone.map((row) => (row.length ? Math.min(...row.map((b) => b.box.top)) : null));
  alone.forEach((row, index) => {
    const same = places.filter((top) => top !== null && Math.abs(top - (places[index] ?? -99)) < 1.5).length;
    if (same >= Math.max(4, pages.length * 0.5)) row.forEach((block) => heads.add(block));
  });
  pages.forEach((blocks) => {
    const top = Math.min(...blocks.map((b) => b.box.top));
    const bottom = Math.max(...blocks.map((b) => b.box.bottom));
    for (const block of blocks) {
      if (block.box.top > top + 6 && block.box.bottom < bottom - 6) continue;
      if (PAGE_NUMBER.test(block.text) || (/[a-z]{3}/i.test(block.text) && (seen.get(keyOf(block)) ?? 0) >= enough)) heads.add(block);
    }
  });
  return heads;
}

/**
 * A caption's lines after the first ones, when they came out as blocks of their own: a formula in a
 * caption ("\u221as = 7 TeV") breaks it up, and its last line would seem to be part of the table.
 */
function wholeCaption(caption: Block, blocks: Block[], isCaption: (block: Block) => boolean): { caption: Block; rest: Block[] } {
  let whole = caption;
  const rest: Block[] = [];
  for (;;) {
    const { left, right, top, bottom } = whole.box;
    const next = blocks.find(
      (b) =>
        b !== caption &&
        !rest.includes(b) &&
        b.kind !== "heading" &&
        !isCaption(b) &&
        b.box.left > left - 3 &&
        // A root sign right after "Figure 2:" leaves the rest of its line, and the lines under it, to other blocks.
        ((whole !== caption && bottom - top < 24 && b.box.left < left + 3 && b.box.top > top - 10 && b.box.bottom > bottom + 10) ||
          (bottom - top < 16 && b.box.left > right - 2 && b.box.left < right + 24 && Math.abs(b.box.top - top) < 8) ||
          (b.box.right < right + 6 && b.box.top > top + 2)) &&
        // Its rows overlap the caption's, or it follows at once in the middle of a sentence.
        (b.box.top < bottom - 2 || (b.box.top < bottom + 3.5 && b.box.left < left + 3 && !/[.:!?)]$/.test(whole.text) && b.box.bottom - b.box.top < 60)),
    );
    if (!next) return { caption: whole, rest };
    rest.push(next);
    whole = {
      ...whole,
      text: `${whole.text} ${next.text}`,
      box: { left: Math.min(left, next.box.left), right: Math.max(right, next.box.right), top, bottom: Math.max(bottom, next.box.bottom) },
      lines: undefined,
    };
  }
}

const MENTION = /\b(fig(?:ure)?s?\.?|tables?)\s*~?((?:[A-Z]\.?)?[1-9]\d*(?:\.\d+){0,2})(?![\d%])/gi;
/** "Figure 3 of [12]" is a figure in another paper. */
const ELSEWHERE = /^[a-z]?\s*(?:of|in|from)\s*(?:\[|\(|[Rr]ef|[A-Z][\w-]+ (?:et al|and|&|\())/;

const labelFor = (kind: CaptionEntry["kind"], number: string) => `${kind === "table" ? "Table" : "Figure"} ${number}`;

/** Which side of their captions a paper's tables are on: the one with more cells, for most of them. */
function usualTableSide(placed: Array<{ entry: CaptionEntry; block: Block; context: PageContext }>): "above" | "below" {
  let votes = 0;
  for (const { entry, block, context } of placed) {
    if (entry.kind !== "table") continue;
    const [above, below] = (["above", "below"] as const).map((tableSide) => {
      const box = captionRegion(block, "table", { ...context, tableSide });
      const there = box && (tableSide === "above" ? box.bottom <= block.box.top : box.top >= block.box.bottom);
      if (!there) return 0;
      return context.blocks.filter((b) => !isBoundary(b) && middleY(b.box) > box.top && middleY(b.box) < box.bottom && overlaps(b.box, box.left, box.right)).length;
    });
    votes += Math.sign(above - below);
  }
  return votes > 0 ? "above" : "below";
}

/**
 * Every figure and table, in page order, each label once. A caption whose picture can't be cropped
 * keeps its page; a figure or table the text names but whose caption wasn't found is listed from
 * its first mention, so nothing the paper numbers goes missing without a word.
 */
export function findCaptions(pages: Block[][], sizes: Array<{ width: number; height: number }>): CaptionEntry[] {
  const heads = runningHeads(pages);
  const layout = documentLayout(
    pages.map((blocks) => blocks.filter((b) => !heads.has(b))),
    sizes,
  );
  const placed: Array<{ entry: CaptionEntry; block: Block; context: PageContext }> = [];
  const found: CaptionEntry[] = [];
  const byLabel = new Map<string, CaptionEntry>();
  pages.forEach((blocks, index) => {
    const size = sizes[index] ?? { width: 612, height: 792 };
    const here: Array<{ entry: CaptionEntry; block: Block }> = [];
    const isCaption = (block: Block) => CAPTION.test(block.text) || BARE.test(block.text);
    for (const original of blocks) {
      if (original.kind === "equation") continue;
      let block = original;
      if (isCaption(original)) {
        const joined = wholeCaption(original, blocks, isCaption);
        block = joined.caption;
        if (joined.rest.length) blocks = blocks.filter((b) => !joined.rest.includes(b)).map((b) => (b === original ? block : b));
      }
      // A table's last cell can run into its caption below it: "25.03 Table 2. Top-1 error…".
      const text = block.text.replace(LEADING_CELL, "");
      const match = CAPTION.exec(text) ?? (block.kind === "paragraph" ? (UNMARKED.exec(text) ?? BARE.exec(text)) : null);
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
    const outside = [...blocks.filter((b) => heads.has(b)), ...(index === 0 ? frontMatterOf(blocks) : [])];
    const context: PageContext = { blocks, page: size, layout, captions: here.map((h) => h.block), outside };
    placed.push(...here.map((h) => ({ ...h, context })));
  });
  const tableSide = usualTableSide(placed);
  for (const { entry, block, context } of placed) {
    const full = { ...context, tableSide };
    entry.box = captionRegion(block, entry.kind, full);
    entry.refine = (graphics) => captionRegion(block, entry.kind, { ...full, graphics });
    entry.text = context.blocks.filter((b) => isBoundary(b) || context.captions?.includes(b) || context.outside?.includes(b)).flatMap(linesOf);
  }
  // "Table 9.7 Our baselines…" is Table 9 and a footnote, in a paper whose tables have whole numbers.
  const parts = found.some((entry) => /\.\d/.test(entry.label));
  pages.forEach((blocks, index) => {
    for (const block of blocks) {
      for (const match of block.text.matchAll(MENTION)) {
        const kind = match[1].toLowerCase().startsWith("t") ? "table" : "figure";
        const label = labelFor(kind, parts || !found.length ? match[2] : match[2].replace(/(\d)\.\d+$/, "$1"));
        if (byLabel.has(label) || Number(match[2]) > 40 || ELSEWHERE.test(block.text.slice(match.index + match[0].length))) continue;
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
    const numbers = new Set(entries.filter((e) => e.kind === kind).map((e) => Number(e.label.split(" ")[1])).filter(Number.isInteger));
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
      if (luminance < 248) {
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
