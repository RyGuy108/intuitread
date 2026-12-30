import { countWords, joinLine, type WordCounts } from "./line-ends";
import type { Box } from "./geometry";

/**
 * Turn a page's positioned text (from pdf.js) into reading blocks: headings, paragraphs and
 * display equations. Everything is in PDF units at scale 1, measured from the top-left corner.
 */

export interface RawItem {
  str: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

type BlockKind = "title" | "heading" | "paragraph" | "equation" | "figure";

export interface Block {
  kind: BlockKind;
  text: string;
  box: Box;
  /** Where each of its lines is: a paragraph beside a picture has short lines and long ones. */
  lines?: Box[];
  /** 1 for sections, 2 for subsections. Headings only. */
  level?: number;
}

export interface OutlineEntry {
  title: string;
  page: number;
  level: number;
}

interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName?: string;
}

/**
 * The size of letters in fonts that don't state one. TeX files from before about 2008 often have
 * their fonts as drawings (Type 3), whose size reads as a small fraction of a point: every word
 * would then be a line of its own. The width of the letters gives it away.
 */
function unstatedSizes(items: PdfTextItem[]): Map<string, number> {
  const fonts = new Map<string, { width: number; letters: number }>();
  for (const item of items) {
    if (typeof item.str !== "string" || !item.str.trim() || !item.fontName || !(item.height < 2)) continue;
    const letters = item.str.trim().length;
    if (item.width / letters < 2.2) continue;
    const font = fonts.get(item.fontName) ?? { width: 0, letters: 0 };
    font.width += item.width;
    font.letters += letters;
    fonts.set(item.fontName, font);
  }
  // Letters are about half as wide as they are high. Fonts close to the main one are its bold or italic.
  const main = [...fonts.values()].sort((a, b) => b.letters - a.letters)[0];
  const usual = main ? main.width / main.letters / 0.47 : 0;
  return new Map(
    [...fonts].map(([name, { width, letters }]) => {
      const size = width / letters / 0.47;
      return [name, Math.abs(size - usual) < usual * 0.3 ? usual : Math.min(size, usual * 2)];
    }),
  );
}

/** Where text is on the page as it is shown, still from the bottom left. */
function onPage(at: number[], pageHeight: number, view: number[] | undefined): number[] {
  if (!view) return at;
  const [a, b, c, d, e, f] = view;
  const turn = (x: number, y: number) => [a * x + c * y, -(b * x + d * y)];
  const [x, y] = turn(at[4], at[5]);
  return [...turn(at[0], at[1]), ...turn(at[2], at[3]), x + e, pageHeight + y - f];
}

/**
 * Convert pdf.js text content items (bottom-left origin) to RawItems. `view` is the transform of
 * the page's viewport at scale 1: wide tables are often on pages that are shown turned.
 */
export function toRawItems(items: unknown[], pageHeight: number, view?: number[]): RawItem[] {
  const result: RawItem[] = [];
  const sizes = unstatedSizes(items as PdfTextItem[]);
  for (const item of items as PdfTextItem[]) {
    if (typeof item.str !== "string" || !item.str.trim() || !item.transform) continue;
    const [a, b, c, d, e, f] = onPage(item.transform, pageHeight, view);
    // Turned text (figure labels written sideways, the arXiv stamp in the margin) is not part of
    // the reading flow, and would read as a sentence across the page if kept.
    if (Math.abs(b) > Math.abs(a) * 0.2 || Math.abs(c) > Math.abs(d) * 0.2) continue;
    const height = (item.height < 2 && sizes.get(item.fontName ?? "")) || item.height || Math.hypot(c, d);
    if (height <= 0) continue;
    result.push({ str: item.str, left: e, top: pageHeight - f - height * 0.8, width: item.width, height });
  }
  return result;
}

interface Line extends Box {
  text: string;
  height: number;
}

const MATH = /[=+\u2212\u00b1\u00d7\u00f7\u2211\u220f\u222b\u2202\u2207\u2264\u2265\u2248\u2260\u221e\u2208\u2209\u2282\u2286\u222a\u2229\u2192\u2190\u21a6\u221a\u2225\u27e8\u27e9\u03b1-\u03c9\u0393-\u03a9^_|{}]/g;
const SECTION_WORDS =
  /^(abstract|introduction|background|related work|method(s|ology)?|approach|experiments?|results|discussion|conclusions?|limitations|acknowledge?ments?|references|bibliography|appendix( [a-z])?)$/i;
const NUMBERED = /^((\d+(\.\d+)*)\.?|[IVX]+\.|[A-Z]\.)\s+\S/;

function groupLines(items: RawItem[]): Line[] {
  const lines: Line[] = [];
  let line: Line | null = null;
  for (const item of items) {
    const box = { left: item.left, right: item.left + item.width, top: item.top, bottom: item.top + item.height };
    if (line) {
      const shared = Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top);
      const sameRow = shared > Math.min(line.height, item.height) * 0.4;
      const continues = box.left >= line.left - 2 && box.left <= line.right + line.height * 3;
      // A caption beside a picture, level with one of its labels.
      const captioned = box.left - line.right > item.height && /^(?:Fig(?:ure)?\.?|FIG(?:URE)?\.?|Table|TABLE)\s*(?:\d+\s*[:.|]|$)/.test(item.str);
      if (sameRow && continues && !captioned) {
        const gap = box.left - line.right;
        const space = gap > item.height * 0.12 && !line.text.endsWith(" ") && !item.str.startsWith(" ");
        line.text += (space ? " " : "") + item.str;
        line.right = Math.max(line.right, box.right);
        line.top = Math.min(line.top, box.top);
        line.bottom = Math.max(line.bottom, box.bottom);
        line.height = Math.max(line.height, item.height);
        continue;
      }
    }
    line = { ...box, text: item.str, height: item.height };
    lines.push(line);
  }
  for (const l of lines) l.text = l.text.replace(/\s+/g, " ").trim();
  return lines.filter((l) => l.text);
}

function bodyHeight(lines: Line[]): number {
  const weighted = lines.flatMap((l) => Array(Math.min(40, Math.ceil(l.text.length / 10))).fill(l.height));
  weighted.sort((a, b) => a - b);
  return weighted[Math.floor(weighted.length / 2)] ?? 10;
}

function joinLines(lines: Line[], words: WordCounts): string {
  return lines.slice(1).reduce((text, line) => joinLine(text, line.text, words), lines[0]?.text ?? "");
}

export function mathScore(text: string): number {
  const compactText = text.replace(/\s/g, "");
  if (!compactText) return 0;
  return (compactText.match(MATH)?.length ?? 0) / compactText.length;
}

function wordCount(text: string): number {
  return text.match(/[A-Za-z]{3,}/g)?.length ?? 0;
}

/** A short line ending in an equation number, e.g. "Attn(Q, K, V) = softmax(QK / d) V (1)". */
export function numberedEquation(text: string): boolean {
  // "as shown in Eq. (3)" is prose that ends in a reference, not an equation.
  if (/\b(eqs?\.?|equations?|in|and|see|of)\s*\(\s*[\w.]+\s*\)\s*$/i.test(text)) return false;
  return text.length <= 160 && /[=<>\u2264\u2265\u2248\u221d]/.test(text) && /\(\s*(?:[A-Z]\.)?\d{1,3}(?:\.\d{1,3}){0,2}[a-z]?\s*\)\s*$/.test(text);
}

export function isProse(text: string): boolean {
  return text.length >= 60 && wordCount(text) >= 8 && mathScore(text) < 0.06;
}

/** A line that opens a caption: "Figure 3: …", "Table 2. …". */
const CAPTION_START = /^(?:fig(?:ure)?\.?|table)\s*(?:(?:[A-Z]\.?)?[1-9]\d*(?:\.\d+){0,2}[a-z]?|[IVX]+)\s*(?:([:|\u2014]|j(?=\s))|\.\s+(?=[A-Z\u00d7(])|\.$)/i;
/** The same in papers that print no mark after the number: "Table 2 Fits to…", or "Table 2" alone. */
const UNMARKED_START = /^(?:Fig(?:ure)?\.?|FIG(?:URE)?\.?|Table|TABLE)\s*(?:[A-Z]\.?)?[1-9]\d*(?:\.\d+){0,2}(?:$|\s+[A-Z][A-Za-z-]*[\s:,])/;

/** Whether a line opens a caption. "…as shown in / Table 3. The model" is a sentence that names one. */
function opensCaption(line: Line, prev: Line | undefined): boolean {
  const match = CAPTION_START.exec(line.text);
  if (!match && !UNMARKED_START.test(line.text)) return false;
  if (match?.[1] || !prev || !/[a-z,(]$/.test(prev.text)) return true;
  const width = line.right - line.left;
  // "Table 6" by itself in the middle of the page.
  if (!match) return /\d$/.test(line.text) && line.left > prev.left + 20;
  if (/^\([a-z]\)\s/i.test(prev.text)) return true;
  // The line before it in a sentence is as long; the label of a picture above it is not.
  if (/\b(?:in|see|and|of|the|to|by|with|from|than|or|both|also)$|[,(]$/.test(prev.text)) return false;
  return prev.right < line.right - width * 0.25 || prev.left > line.left + width * 0.2;
}

/** The usual space between two lines of a paragraph on this page. */
function lineGap(lines: Line[], body: number): number {
  const gaps: number[] = [];
  lines.forEach((line, index) => {
    const prev = lines[index - 1];
    if (!prev || line.right - line.left < 150 || prev.right - prev.left < 150) return;
    const gap = line.top - prev.bottom;
    if (gap > -body * 0.5 && gap < body * 1.2) gaps.push(gap);
  });
  gaps.sort((a, b) => a - b);
  return gaps.length >= 5 ? gaps[Math.floor(gaps.length / 2)] : body * 0.25;
}

function classify(lines: Line[], body: number, first: boolean, words: WordCounts): Block {
  const text = joinLines(lines, words);
  const box = {
    left: Math.min(...lines.map((l) => l.left)),
    right: Math.max(...lines.map((l) => l.right)),
    top: lines[0].top,
    bottom: lines[lines.length - 1].bottom,
  };
  const at = lines.map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
  const height = lines.reduce((sum, l) => sum + l.height, 0) / lines.length;
  if (first && height >= body * 1.4 && lines.length <= 4) return { kind: "title", text, box, lines: at };
  const short =
    lines.length <= 2 && text.length <= 120 && !/[.:;,]$/.test(text) && wordCount(text) >= 1 && mathScore(text) < 0.03;
  const numbered = NUMBERED.exec(text);
  if (short && (SECTION_WORDS.test(text.replace(/^[\dIVX.\s]+/, "")) || height >= body * 1.12 || (numbered && text.length < 80 && wordCount(text) >= 1 && mathScore(text) < 0.05))) {
    const level = numbered?.[2]?.includes(".") ? 2 : 1;
    return { kind: "heading", text, box, lines: at, level };
  }
  if (CAPTION_START.test(text)) return { kind: "paragraph", text, box, lines: at };
  const count = wordCount(text);
  if (lines.length <= 2 && numberedEquation(text)) return { kind: "equation", text, box, lines: at };
  if (lines.length <= 4 && text.length <= 400 && (mathScore(text) > 0.1 || count === 0 || (count <= 2 && mathScore(text) > 0))) {
    return { kind: "equation", text, box, lines: at };
  }
  return { kind: "paragraph", text, box, lines: at };
}

/** Group a page's text items into blocks in reading (content stream) order. */
export function structurePage(items: RawItem[]): Block[] {
  return structurePages([items])[0];
}

/** The same for a whole paper, whose words show how to mend the ones its lines break in two. */
export function structurePages(pages: RawItem[][]): Block[][] {
  const lines = pages.map(groupLines);
  const words = countWords(lines.flat().map((line) => line.text));
  return lines.map((page) => blocksOf(page, words));
}

function blocksOf(lines: Line[], words: WordCounts): Block[] {
  if (!lines.length) return [];
  const body = bodyHeight(lines);
  const usualGap = lineGap(lines, body);
  const groups: Line[][] = [];
  let current: Line[] = [];
  for (const line of lines) {
    const prev = current[current.length - 1];
    if (prev) {
      const gap = line.top - prev.bottom;
      const movedUp = line.top < prev.top - body * 0.5;
      const otherColumn = line.left > prev.right || line.right < prev.left;
      const fontChange = Math.abs(line.height - prev.height) > body * 0.15;
      const setIn = line.left - prev.left > body * 0.8 && line.left - prev.left < body * 4;
      const blockRight = Math.max(...current.map((l) => l.right));
      const prevShort = prev.right < blockRight - body * 1.5;
      const prevEquation = mathScore(prev.text) > 0.1 || mathScore(line.text) > 0.1;
      // An equation line that ends in its number stands alone, however tight the spacing.
      const numbered = numberedEquation(prev.text) || numberedEquation(line.text);
      // A caption is not part of what is printed above it, nor a table's first row of its caption.
      const inCaption = opensCaption(current[0], undefined);
      // Nor one set as close as its own lines: its sentence has ended, and this starts elsewhere.
      const header = inCaption && /^table/i.test(current[0].text) && /\.$/.test(prev.text) && Math.abs(line.left - current[0].left) > 4 && Math.abs(line.left - prev.left) > 4 && (line.text.match(/\b(?:the|of|and|to|in|is|are|that|with|by)\b/g)?.length ?? 0) < 3;
      const caption = header || opensCaption(line, prev) || (inCaption && gap > usualGap + body * 0.25);
      // The second line of a caption is often set in under its first word.
      const indented = !inCaption && setIn;
      if (caption || numbered || gap > body * 0.9 || movedUp || otherColumn || fontChange || (indented && (prevShort || current.length === 1)) || (prevEquation && gap > body * 0.4)) {
        groups.push(current);
        current = [];
      }
    }
    current.push(line);
  }
  if (current.length) groups.push(current);
  const blocks: Block[] = [];
  groups.forEach((group, index) => {
    const block = classify(group, body, index === 0, words);
    if (/^\d{1,4}$/.test(block.text)) return; // page numbers
    // A display equation often comes out as several pieces (fractions, sums, its number).
    const prev = blocks[blocks.length - 1];
    if (
      prev?.kind === "equation" &&
      block.kind === "equation" &&
      block.box.top - prev.box.bottom < body * 2.5 &&
      block.box.top >= prev.box.top - body
    ) {
      prev.text = `${prev.text} ${block.text}`;
      prev.lines = [...(prev.lines ?? []), ...(block.lines ?? [])];
      prev.box = {
        left: Math.min(prev.box.left, block.box.left),
        right: Math.max(prev.box.right, block.box.right),
        top: Math.min(prev.box.top, block.box.top),
        bottom: Math.max(prev.box.bottom, block.box.bottom),
      };
      return;
    }
    blocks.push(block);
  });
  return blocks;
}

/** Headings in document order, for when the PDF has no built-in outline. */
export function outlineFromBlocks(pages: Block[][]): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  pages.forEach((blocks, index) => {
    for (const block of blocks) {
      if (block.kind === "heading") entries.push({ title: block.text, page: index + 1, level: block.level ?? 1 });
    }
  });
  return entries.slice(0, 200);
}
