"use client";

import type { Rect } from "./api";
import { toPageRects } from "./geometry";

export interface PageSegment {
  page: number;
  text: string;
  rects: Rect[];
}

export interface PageSelection {
  segments: PageSegment[];
  text: string;
  /** Where the selection ends on screen, to place the selection menu. */
  end: DOMRect;
}

/** Clean up text copied out of a PDF: rejoin hyphenated line breaks and collapse whitespace. */
export function cleanText(text: string): string {
  return text
    .replace(/-\n(\w)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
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
  return { segments, text: segments.map((s) => s.text).join(" "), end };
}
