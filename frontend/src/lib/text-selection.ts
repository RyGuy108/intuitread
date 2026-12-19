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

/** Call after the text layer has rendered. Returns a cleanup function. */
export function enhanceTextLayer(layer: HTMLElement): () => void {
  const end = document.createElement("div");
  end.className = "endOfContent";
  layer.append(end);
  const onDown = () => layer.classList.add("selecting");
  layer.addEventListener("mousedown", onDown);
  layers.set(layer, end);
  listen();
  return () => {
    layer.removeEventListener("mousedown", onDown);
    layers.delete(layer);
    end.remove();
  };
}
