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

export type BlockKind = "title" | "heading" | "paragraph" | "equation" | "figure";

export interface Block {
  kind: BlockKind;
  text: string;
  box: Box;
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
}

/** Convert pdf.js text content items (bottom-left origin) to RawItems. */
export function toRawItems(items: unknown[], pageHeight: number): RawItem[] {
  const result: RawItem[] = [];
  for (const item of items as PdfTextItem[]) {
    if (typeof item.str !== "string" || !item.str.trim() || !item.transform) continue;
    const [a, b, c, d, e, f] = item.transform;
    // Turned text (figure labels written sideways, the arXiv stamp in the margin) is not part of
    // the reading flow, and would read as a sentence across the page if kept.
    if (Math.abs(b) > Math.abs(a) * 0.2 || Math.abs(c) > Math.abs(d) * 0.2) continue;
    const height = item.height || Math.hypot(c, d);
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

export function groupLines(items: RawItem[]): Line[] {
  const lines: Line[] = [];
  let line: Line | null = null;
  for (const item of items) {
    const box = { left: item.left, right: item.left + item.width, top: item.top, bottom: item.top + item.height };
    if (line) {
      const shared = Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top);
      const sameRow = shared > Math.min(line.height, item.height) * 0.4;
      const continues = box.left >= line.left - 2 && box.left <= line.right + line.height * 3;
      if (sameRow && continues) {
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

function joinLines(lines: Line[]): string {
  let text = "";
  for (const line of lines) {
    if (!text) text = line.text;
    else if (/[a-z]-$/.test(text) && /^[a-z]/.test(line.text)) text = text.slice(0, -1) + line.text;
    else text += " " + line.text;
  }
  return text;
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
  return text.length <= 160 && /[=<>\u2264\u2265\u2248\u221d]/.test(text) && /\(\s*(?:[A-Z]\.)?\d{1,3}(?:\.\d{1,3})?[a-z]?\s*\)\s*$/.test(text);
}

export function isProse(text: string): boolean {
  return text.length >= 60 && wordCount(text) >= 8 && mathScore(text) < 0.06;
}

function classify(lines: Line[], body: number, first: boolean): Block {
  const text = joinLines(lines);
  const box = {
    left: Math.min(...lines.map((l) => l.left)),
    right: Math.max(...lines.map((l) => l.right)),
    top: lines[0].top,
    bottom: lines[lines.length - 1].bottom,
  };
  const height = lines.reduce((sum, l) => sum + l.height, 0) / lines.length;
  if (first && height >= body * 1.4 && lines.length <= 4) return { kind: "title", text, box };
  const short =
    lines.length <= 2 && text.length <= 120 && !/[.:;,]$/.test(text) && wordCount(text) >= 1 && mathScore(text) < 0.03;
  const numbered = NUMBERED.exec(text);
  if (short && (SECTION_WORDS.test(text.replace(/^[\dIVX.\s]+/, "")) || height >= body * 1.12 || (numbered && text.length < 80 && wordCount(text) >= 1 && mathScore(text) < 0.05))) {
    const level = numbered?.[2]?.includes(".") ? 2 : 1;
    return { kind: "heading", text, box, level };
  }
  const words = wordCount(text);
  if (lines.length <= 2 && numberedEquation(text)) return { kind: "equation", text, box };
  if (lines.length <= 4 && text.length <= 400 && (mathScore(text) > 0.1 || words === 0 || (words <= 2 && mathScore(text) > 0))) {
    return { kind: "equation", text, box };
  }
  return { kind: "paragraph", text, box };
}

/** Group a page's text items into blocks in reading (content stream) order. */
export function structurePage(items: RawItem[]): Block[] {
  const lines = groupLines(items);
  if (!lines.length) return [];
  const body = bodyHeight(lines);
  const groups: Line[][] = [];
  let current: Line[] = [];
  for (const line of lines) {
    const prev = current[current.length - 1];
    if (prev) {
      const gap = line.top - prev.bottom;
      const movedUp = line.top < prev.top - body * 0.5;
      const otherColumn = line.left > prev.right || line.right < prev.left;
      const fontChange = Math.abs(line.height - prev.height) > body * 0.15;
      const indented = line.left - prev.left > body * 0.8 && line.left - prev.left < body * 4;
      const blockRight = Math.max(...current.map((l) => l.right));
      const prevShort = prev.right < blockRight - body * 1.5;
      const prevEquation = mathScore(prev.text) > 0.1 || mathScore(line.text) > 0.1;
      // An equation line that ends in its number stands alone, however tight the spacing.
      const numbered = numberedEquation(prev.text) || numberedEquation(line.text);
      if (numbered || gap > body * 0.9 || movedUp || otherColumn || fontChange || (indented && (prevShort || current.length === 1)) || (prevEquation && gap > body * 0.4)) {
        groups.push(current);
        current = [];
      }
    }
    current.push(line);
  }
  if (current.length) groups.push(current);
  const blocks: Block[] = [];
  groups.forEach((group, index) => {
    const block = classify(group, body, index === 0);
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
