"use client";

/**
 * Make text selection in pdf.js text layers behave like the official pdf.js viewer, across pages.
 *
 * A text layer is a stack of absolutely positioned spans. Without help, dragging into the gap
 * between two lines (or past the end of a page) makes the browser jump the selection to the end
 * of the page or back to its start. pdf.js fixes this with an "endOfContent" element: while a
 * selection is in progress it covers the layer, and it is moved right next to the end of the
 * selection so that the empty space after the last selected word belongs to that word's page.
 * This file is a port of pdf.js's TextLayerBuilder selection listener.
 */
const layers = new Map<HTMLElement, HTMLElement>();
let listening = false;
let pointerDown = false;
let previousRange: Range | null = null;

function reset(end: HTMLElement, layer: HTMLElement) {
  layer.append(end);
  end.style.width = "";
  end.style.height = "";
  end.style.userSelect = "";
  layer.classList.remove("selecting");
}

function resetAll() {
  layers.forEach(reset);
  previousRange = null;
}

function onSelectionChange() {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) {
    resetAll();
    return;
  }
  // Every layer the selection touches is "selecting", so its gaps belong to it.
  const active = new Set<HTMLElement>();
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    for (const layer of layers.keys()) {
      if (!active.has(layer) && range.intersectsNode(layer)) active.add(layer);
    }
  }
  for (const [layer, end] of layers) {
    if (active.has(layer)) layer.classList.add("selecting");
    else reset(end, layer);
  }
  if (!pointerDown) return;

  // Move the endOfContent element next to the moving end of the selection. Firefox does not
  // need this, but it does no harm there.
  const range = selection.getRangeAt(0);
  const modifyStart =
    previousRange !== null &&
    (range.compareBoundaryPoints(Range.END_TO_END, previousRange) === 0 ||
      range.compareBoundaryPoints(Range.START_TO_END, previousRange) === 0);
  let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
  if (anchor?.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
  if (!modifyStart && range.endOffset === 0 && anchor) {
    // The selection ends at the very start of a node: attach to the previous non-empty one.
    do {
      while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
      anchor = anchor?.previousSibling ?? null;
    } while (anchor && !anchor.childNodes.length);
  }
  const anchorElement = anchor instanceof Element ? anchor : null;
  const layer = anchorElement?.parentElement?.closest<HTMLElement>(".textLayer") ?? null;
  const end = layer ? layers.get(layer) : undefined;
  if (layer && end && anchorElement?.parentElement) {
    end.style.width = layer.style.width;
    end.style.height = layer.style.height;
    end.style.userSelect = "text";
    anchorElement.parentElement.insertBefore(end, modifyStart ? anchorElement : anchorElement.nextSibling);
  }
  previousRange = range.cloneRange();
}

function listen() {
  if (listening) return;
  listening = true;
  document.addEventListener("pointerdown", () => {
    pointerDown = true;
  });
  document.addEventListener("pointerup", () => {
    pointerDown = false;
    resetAll();
  });
  window.addEventListener("blur", () => {
    pointerDown = false;
    resetAll();
  });
  document.addEventListener("keyup", () => {
    if (!pointerDown) resetAll();
  });
  document.addEventListener("selectionchange", onSelectionChange);
}

interface TextPoint {
  node: Text;
  offset: number;
  /** How far the point is above or below the text it was matched to, in line heights. */
  away: number;
}

/** The place in a layer's text nearest to a point on screen: same line first, then sideways. */
function nearestText(layer: HTMLElement, x: number, y: number): TextPoint | null {
  let best: { node: Text; rect: DOMRect; score: number; away: number } | null = null;
  for (const span of layer.querySelectorAll<HTMLElement>("span")) {
    const node = span.firstChild;
    if (span.childNodes.length !== 1 || !(node instanceof Text) || !node.data.trim()) continue;
    const rect = span.getBoundingClientRect();
    if (!rect.height) continue;
    const dy = Math.max(rect.top - y, y - rect.bottom, 0);
    const dx = Math.max(rect.left - x, x - rect.right, 0);
    const score = dy * 1000 + dx;
    if (!best || score < best.score) best = { node, rect, score, away: dy / rect.height };
  }
  if (!best) return null;
  const { node, rect, away } = best;
  if (x <= rect.left) return { node, offset: 0, away };
  if (x >= rect.right) return { node, offset: node.length, away };
  // The first character whose middle is past the point.
  const range = document.createRange();
  let low = 0;
  let high = node.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    range.setStart(node, middle);
    range.setEnd(node, middle + 1);
    const box = range.getBoundingClientRect();
    if ((box.left + box.right) / 2 < x) low = middle + 1;
    else high = middle;
  }
  return { node, offset: low, away };
}

/** Whether a piece of text runs another way, as on a page that is stored on its side. */
function turned(span: Element, layer: HTMLElement): boolean {
  if ((layer.dataset.mainRotation ?? "0") !== "0") return true;
  const { width, height } = span.getBoundingClientRect();
  return (span.textContent ?? "").trim().length > 2 && height > width * 1.5;
}

/** Scroll the pages when a drag we follow is held this close (px) to their top or bottom edge. */
const EDGE = 28;

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));

/**
 * Follow a drag over the text until it is let go.
 *
 * A drag that starts just outside the text (left of a line, or between two lines) has nothing
 * under it to select from, and one that starts on the very edge of a line loses its start when
 * endOfContent moves; either way the browser selects nothing. Such a drag starts from the nearest
 * text, and all of it is followed here.
 *
 * Any other drag is the browser's own while it is over the pages. Over a side panel, the reader's
 * bar or outside the window the browser would take in the rest of the paper and the words of the
 * panel, so there the text nearest to the pointer is selected instead.
 */
function followDrag(event: MouseEvent, layer: HTMLElement) {
  const pages = layer.closest<HTMLElement>(".pages");
  const selection = document.getSelection();
  if (event.button !== 0 || !pages || !selection || layer.closest(".mode-snip")) return;
  const nearest = nearestText(layer, event.clientX, event.clientY);
  const beside =
    !event.shiftKey &&
    event.detail <= 1 &&
    // The places are worked out for lines that run from left to right.
    !(event.target instanceof Element && event.target !== layer && turned(event.target, layer)) &&
    !!nearest &&
    nearest.away <= 1.2 &&
    !(event.target === nearest.node.parentElement && nearest.offset > 0 && nearest.offset < nearest.node.length);
  const from = beside ? nearest : null;
  if (from) {
    event.preventDefault();
    // preventDefault also keeps focus where it was; a click on the page should leave a text box.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    selection.removeAllRanges();
  }
  const start = { x: event.clientX, y: event.clientY };
  let current = layer;
  let at = start;
  let moved = false;
  const ours = () => moved && (!!from || !pages.contains(document.elementFromPoint(at.x, at.y)));
  const extend = () => {
    const box = pages.getBoundingClientRect();
    const x = clamp(at.x, box.left + 1, box.right - 1);
    const y = clamp(at.y, box.top + 1, box.bottom - 1);
    const under = document.elementFromPoint(x, y)?.closest(".pdfPage")?.querySelector<HTMLElement>(".textLayer");
    if (under && layers.has(under)) current = under;
    const to = nearestText(current, x, y);
    if (!to) return;
    if (!from) {
      if (selection.anchorNode && pages.contains(selection.anchorNode)) selection.extend(to.node, to.offset);
    } else if (from.node.isConnected) selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  };
  const onMove = (move: MouseEvent) => {
    at = { x: move.clientX, y: move.clientY };
    moved ||= Math.hypot(at.x - start.x, at.y - start.y) >= 3;
    if (!ours()) return;
    // Keeps the browser from selecting as well.
    if (!from) move.preventDefault();
    extend();
  };
  const scroller = setInterval(() => {
    if (!ours()) return;
    const box = pages.getBoundingClientRect();
    const step = at.y > box.bottom - EDGE ? 14 : at.y < box.top + EDGE ? -14 : 0;
    if (!step) return;
    pages.scrollTop += step;
    extend();
  }, 16);
  const stop = () => {
    if (!from && ours()) extend();
    clearInterval(scroller);
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

/** Call after the text layer has rendered. Returns a cleanup function. */
export function enhanceTextLayer(layer: HTMLElement): () => void {
  const end = document.createElement("div");
  end.className = "endOfContent";
  layer.append(end);
  const onDown = (event: MouseEvent) => {
    layer.classList.add("selecting");
    followDrag(event, layer);
  };
  layer.addEventListener("mousedown", onDown);
  layers.set(layer, end);
  listen();
  return () => {
    layer.removeEventListener("mousedown", onDown);
    layers.delete(layer);
    end.remove();
  };
}
