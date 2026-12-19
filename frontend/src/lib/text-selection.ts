"use client";

/**
 * Make text selection in a pdf.js text layer behave like the official viewer.
 *
 * The text layer is a stack of absolutely positioned spans. Without help, dragging into the gap
 * between two lines makes the browser extend the selection to the end of the page, which is why
 * highlighting felt jumpy. pdf.js fixes this with an "endOfContent" element that, while a
 * selection is in progress, covers the whole layer so the gaps belong to it. This file does the
 * same for our own text layers.
 */
const layers = new Map<HTMLElement, HTMLElement>();
let listening = false;
let pointerDown = false;

function reset(end: HTMLElement, layer: HTMLElement) {
  layer.append(end);
  layer.classList.remove("selecting");
}

function listen() {
  if (listening) return;
  listening = true;
  document.addEventListener("pointerdown", () => {
    pointerDown = true;
  });
  document.addEventListener("pointerup", () => {
    pointerDown = false;
    layers.forEach(reset);
  });
  window.addEventListener("blur", () => {
    pointerDown = false;
    layers.forEach(reset);
  });
  document.addEventListener("selectionchange", () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) {
      layers.forEach(reset);
      return;
    }
    const range = selection.getRangeAt(0);
    for (const [layer, end] of layers) {
      if ((!range.collapsed || pointerDown) && range.intersectsNode(layer)) {
        layer.classList.add("selecting");
      } else if (!pointerDown) {
        reset(end, layer);
      }
    }
  });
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
