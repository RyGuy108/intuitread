"use client";

import type { Rect } from "./api";
import { toPageRects } from "./geometry";
import { joinLine } from "./line-ends";

export interface PageSegment {
  page: number;
  text: string;
  rects: Rect[];
}

export interface PageSelection {
  segments: PageSegment[];
  text: string;
  /** Where the selection is on screen, to place the selection menu: its last line, and all of it. */
  end: DOMRect;
  top: number;
  bottom: number;
}

/** Clean up text copied out of a PDF: rejoin hyphenated line breaks and collapse whitespace. */
export function cleanText(text: string): string {
  return text
    .split("\n")
    .reduce((before, line) => joinLine(before, line))
    .replace(/\s+/g, " ")
    .trim();
}

const WORD = /[\p{L}\p{N}\p{M}]/u;

/** Where the word around `offset` starts and ends in `text`; both are `offset` outside a word. */
export function wordAround(text: string, offset: number): [number, number] {
  let start = offset;
  let end = offset;
  while (start > 0 && WORD.test(text[start - 1])) start -= 1;
  while (end < text.length && WORD.test(text[end])) end += 1;
  return [start, end];
}

/** The text node after (or before) one on the same line that touches it, so a word a PDF
 * splits into two pieces is still one word. */
function touching(node: Text, direction: 1 | -1): Text | null {
  const span = node.parentElement;
  const next = direction === 1 ? span?.nextElementSibling : span?.previousElementSibling;
  const text = next?.tagName === "SPAN" && next.childNodes.length === 1 ? next.firstChild : null;
  if (!span || !next || !(text instanceof Text)) return null;
  const a = span.getBoundingClientRect();
  const b = next.getBoundingClientRect();
  const gap = direction === 1 ? b.left - a.right : a.left - b.right;
  const sameLine = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) * 0.6;
  return sameLine && Math.abs(gap) < a.height * 0.08 ? text : null;
}

/**
 * Grow a selection in the paper to whole words at both ends, so letting go in the middle of one
 * never leaves "opose a new simple…" in a quote. An end that sits between words stays put.
 */
export function snapToWords(selection: Selection, root: HTMLElement): void {
  if (selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const inLayer = (node: Node): node is Text =>
    node instanceof Text && root.contains(node) && !!node.parentElement?.closest(".textLayer");
  let { startContainer: from, startOffset: start, endContainer: to, endOffset: end } = range;
  if (inLayer(from) && start < from.length && WORD.test(from.data[start])) {
    start = wordAround(from.data, start)[0];
    for (let before = start === 0 ? touching(from, -1) : null; before; before = start === 0 ? touching(before, -1) : null) {
      if (!WORD.test(before.data.at(-1) ?? "")) break;
      from = before;
      start = wordAround(before.data, before.length)[0];
    }
  }
  if (inLayer(to) && end > 0 && WORD.test(to.data[end - 1])) {
    end = wordAround(to.data, end)[1];
    for (let after = end === to.length ? touching(to, 1) : null; after; after = end === after.length ? touching(after, 1) : null) {
      if (!WORD.test(after.data[0] ?? "")) break;
      to = after;
      end = wordAround(after.data, 0)[1];
    }
  }
  if (from === range.startContainer && start === range.startOffset && to === range.endContainer && end === range.endOffset) return;
  selection.setBaseAndExtent(from, start, to, end);
}

/**
 * Read the current selection as one piece per PDF page. A drag can run past the end of a page
 * onto the next, so each page gets its own text and highlight rectangles.
 *
 * Rectangles come from the selected text nodes only. The range's own client rects also include
 * whole elements (spans, line breaks and pdf.js's page-sized endOfContent box), which is what
 * made highlights sometimes cover a whole column or miss words.
 */
export function readPageSelection(selection: Selection, root: HTMLElement): PageSelection | null {
  if (selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const common =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!common || !root.contains(common) || common.closest(".marginColumn, .highlightTip")) return null;

  const segments: PageSegment[] = [];
  const clientRects: DOMRect[] = [];
  for (const surface of root.querySelectorAll<HTMLElement>(".pdfPage")) {
    const layer = surface.querySelector<HTMLElement>(".textLayer");
    const row = surface.closest<HTMLElement>("[data-page]");
    if (!layer || !row || !range.intersectsNode(layer)) continue;
    const part = document.createRange();
    part.selectNodeContents(layer);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) {
      part.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) {
      part.setEnd(range.endContainer, range.endOffset);
    }
    let text = "";
    const pageRects: DOMRect[] = [];
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!part.intersectsNode(node)) continue;
      if (node instanceof HTMLBRElement) {
        text += "\n";
        continue;
      }
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const textNode = node as Text;
      const start = node === part.startContainer ? part.startOffset : 0;
      const stop = node === part.endContainer ? part.endOffset : textNode.length;
      if (stop <= start) continue;
      text += textNode.data.slice(start, stop);
      const piece = document.createRange();
      piece.setStart(textNode, start);
      piece.setEnd(textNode, stop);
      for (const rect of piece.getClientRects()) {
        if (rect.width > 0.5 && rect.height > 0.5) pageRects.push(rect);
      }
    }
    const cleaned = cleanText(text);
    const rects = toPageRects(pageRects, surface.getBoundingClientRect());
    if (!cleaned || !rects.length) continue;
    segments.push({ page: Number(row.dataset.page), text: cleaned, rects });
    clientRects.push(...pageRects);
  }
  if (!segments.length) return null;
  // Text nodes are walked in reading order, so the last rectangle is where the drag ended.
  const end = clientRects[clientRects.length - 1];
  // Not Math.min(...all): a whole paper has more rectangles than a call takes arguments.
  const top = clientRects.reduce((least, rect) => Math.min(least, rect.top), end.top);
  const bottom = clientRects.reduce((most, rect) => Math.max(most, rect.bottom), end.bottom);
  return { segments, text: segments.map((s) => s.text).join(" "), end, top, bottom };
}
