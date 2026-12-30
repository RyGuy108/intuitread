import type { PDFDocumentProxy } from "pdfjs-dist";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { drawFirstPage, takeFirstPage } from "./first-page";

beforeEach(() => {
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("document", { createElement: () => ({}) });
});
afterEach(() => vi.unstubAllGlobals());

function paper(drawn: Promise<void> = Promise.resolve()) {
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: drawn }),
    getTextContent: () => Promise.resolve({ items: [], styles: {} }),
  };
  return { getPage: () => Promise.resolve(page) } as unknown as PDFDocumentProxy;
}

test("the page drawn ahead is handed over once", async () => {
  const doc = paper();
  drawFirstPage(doc, 3, 1.2);
  expect(await takeFirstPage(doc, 2, 1.2)).toBeNull();
  expect((await takeFirstPage(doc, 3, 1.2))?.picture).toMatchObject({ width: 720, height: 960 });
  expect(await takeFirstPage(doc, 3, 1.2)).toBeNull();
});

test("one drawn at another size, or that failed, is drawn again in its place", async () => {
  const zoomed = paper();
  drawFirstPage(zoomed, 1, 1.2);
  expect(await takeFirstPage(zoomed, 1, 1.4)).toBeNull();
  const broken = paper(Promise.reject(new Error("no")));
  drawFirstPage(broken, 1, 1.2);
  expect(await takeFirstPage(broken, 1, 1.2)).toBeNull();
});
