import type { PDFDocumentProxy } from "pdfjs-dist";

import { drawOn } from "./draw-order";
import { trimToInk, wipeNeighbours } from "./gallery";
import type { Box } from "./geometry";
import type { PaperObject } from "./objects";

/** Pictures of a paper's figures, tables and equations, cut out of its pages. */

export interface Crop {
  /** A PNG data URL. */
  src: string;
  /** Its size on the page, in PDF units. */
  width: number;
  height: number;
}

/** Crops are rendered at this many pixels per PDF unit: sharp on high-density screens. */
const CROP_SCALE = 2.5;
/** How far a bracket or a sum may reach out of the text of its equation, in PDF units. */
const REACH = 14;

// Crops by document and region, so switching tabs or papers back and forth renders nothing twice.
const crops = new WeakMap<PDFDocumentProxy, Map<string, Promise<Crop | null>>>();

async function renderPage(doc: PDFDocumentProxy, pageNumber: number): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: CROP_SCALE });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const drawing = page.render({ canvas, viewport });
  drawing.onContinue = drawOn;
  await drawing.promise;
  return canvas;
}

// One rendered page at a time is kept: the gallery walks the paper page by page.
let lastPage: { doc: PDFDocumentProxy; page: number; canvas: Promise<HTMLCanvasElement> } | null = null;

function pageCanvas(doc: PDFDocumentProxy, page: number): Promise<HTMLCanvasElement> {
  if (lastPage?.doc !== doc || lastPage.page !== page) lastPage = { doc, page, canvas: renderPage(doc, page) };
  return lastPage.canvas;
}

/**
 * A picture of one region of a page, trimmed to its ink when `trim` is set. With `alone`, ink that
 * belongs to the lines above and below the region is left out, and brackets that reach out of it
 * are kept whole. `omit` is a part of the region to leave blank.
 */
export function crop(doc: PDFDocumentProxy, page: number, box: Box, trim: boolean, alone = false, omit?: Box): Promise<Crop | null> {
  let byDoc = crops.get(doc);
  if (!byDoc) crops.set(doc, (byDoc = new Map()));
  const key = `${page}:${box.left},${box.top},${box.right},${box.bottom}:${trim}:${alone}`;
  let found = byDoc.get(key);
  if (!found) {
    found = pageCanvas(doc, page).then((canvas) => {
      const reach = alone ? REACH : 0;
      const x = Math.max(0, Math.floor(box.left * CROP_SCALE));
      const y = Math.max(0, Math.floor((box.top - reach) * CROP_SCALE));
      const w = Math.min(canvas.width, Math.ceil(box.right * CROP_SCALE)) - x;
      const h = Math.min(canvas.height, Math.ceil((box.bottom + reach) * CROP_SCALE)) - y;
      if (w <= 0 || h <= 0) return null;
      const cut = document.createElement("canvas");
      cut.width = w;
      cut.height = h;
      const context = cut.getContext("2d", { willReadFrequently: true });
      if (!context) return null;
      context.drawImage(canvas, x, y, w, h, 0, 0, w, h);
      if (omit) {
        context.fillStyle = "#fff";
        context.fillRect(omit.left * CROP_SCALE - x, omit.top * CROP_SCALE - y, (omit.right - omit.left) * CROP_SCALE, (omit.bottom - omit.top) * CROP_SCALE);
      }
      let region = { x: 0, y: 0, w, h };
      const image = trim || alone ? context.getImageData(0, 0, w, h) : null;
      if (image && alone) {
        wipeNeighbours(image.data, w, box.top * CROP_SCALE - y, box.bottom * CROP_SCALE - y);
        context.putImageData(image, 0, 0);
      }
      if (image && trim) {
        const inked = trimToInk(image.data, w, region);
        if (!inked || inked.h < 12) return null;
        region = inked;
      }
      const out = document.createElement("canvas");
      out.width = region.w;
      out.height = region.h;
      out.getContext("2d")?.drawImage(cut, region.x, region.y, region.w, region.h, 0, 0, region.w, region.h);
      return { src: out.toDataURL("image/png"), width: region.w / CROP_SCALE, height: region.h / CROP_SCALE };
    });
    byDoc.set(key, found);
    // A render that failed (the paper closing, say) may work when asked again.
    found.catch(() => byDoc.delete(key));
  }
  return found;
}

export function cropObject(doc: PDFDocumentProxy, object: PaperObject): Promise<Crop | null> {
  if (!object.box) return Promise.resolve(null);
  return crop(doc, object.page, object.box, true, object.kind === "equation", object.omit);
}
