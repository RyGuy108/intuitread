import type { PDFDocumentProxy } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";

import { drawOn } from "./draw-order";
import { canvasRatio } from "./zoom";

// The page a paper opens at is drawn apart from the app's own page, while that is still being put
// together around it. The app then only has to copy the picture.

export interface FirstPage {
  picture: HTMLCanvasElement;
  text: Promise<TextContent>;
}

interface Drawing {
  number: number;
  scale: number;
  deviceRatio: number;
  page: Promise<FirstPage>;
}

const drawings = new WeakMap<PDFDocumentProxy, Drawing>();

/** Start drawing the page a paper opens at. */
export function drawFirstPage(doc: PDFDocumentProxy, number: number, scale: number): void {
  const deviceRatio = window.devicePixelRatio || 1;
  const draw = async (): Promise<FirstPage> => {
    const page = await doc.getPage(number);
    const viewport = page.getViewport({ scale });
    const ratio = canvasRatio(viewport.width, viewport.height, deviceRatio);
    const picture = document.createElement("canvas");
    picture.width = Math.floor(viewport.width * ratio);
    picture.height = Math.floor(viewport.height * ratio);
    const task = page.render({
      canvas: picture,
      viewport,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    });
    task.onContinue = drawOn;
    const text = page.getTextContent();
    text.catch(() => undefined);
    await task.promise;
    return { picture, text };
  };
  const page = draw();
  page.catch(() => undefined); // the page is then drawn in its place, as any other
  drawings.set(doc, { number, scale, deviceRatio, page });
}

/** That page, once, if it was drawn at this size. Null when it has to be drawn. */
export async function takeFirstPage(doc: PDFDocumentProxy, number: number, scale: number): Promise<FirstPage | null> {
  const drawing = drawings.get(doc);
  if (!drawing || drawing.number !== number) return null;
  drawings.delete(doc);
  if (drawing.scale !== scale || drawing.deviceRatio !== (window.devicePixelRatio || 1)) return null;
  return drawing.page.catch(() => null);
}
