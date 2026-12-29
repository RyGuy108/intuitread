import type { PDFDocumentProxy } from "pdfjs-dist";
import { expect, it } from "vitest";

import { readLinks } from "./references";

const size = { width: 612, height: 792 };

/** A one-page PDF with a citation link whose target is, or isn't, in the file. */
function paper(held: boolean): PDFDocumentProxy {
  const lines = ["Attention [1] helps.", "References", "[1] A. Vaswani. Attention is all you need. NeurIPS, 2017.", "[2] J. Ba. Layer normalization. arXiv, 2016."];
  const page = {
    getViewport: () => ({ ...size, convertToViewportPoint: (x: number, y: number) => [x, size.height - y] }),
    getAnnotations: async () => [{ subtype: "Link", rect: [400, 100, 420, 110], dest: "cite.vaswani" }],
    getTextContent: async () => ({
      items: lines.map((str, index) => ({ str, transform: [10, 0, 0, 10, 72, 700 - index * 20], width: str.length * 5, height: 10, hasEOL: true })),
    }),
  };
  return {
    getPage: async () => page,
    getDestination: async () => (held ? [0, { name: "XYZ" }, 72, 670] : null),
    getPageIndex: async () => 0,
  } as unknown as PDFDocumentProxy;
}

it("reads the citations from the text when the file's own links lead nowhere", async () => {
  const dead = await readLinks(paper(false), [size]);
  expect(dead.index.pages[0]).toHaveLength(1);
  expect((await dead.target(dead.index.pages[0][0]))?.text).toContain("Attention is all you need");
});

it("uses the file's own links when they work", async () => {
  const { index } = await readLinks(paper(true), [size]);
  expect(index.pages[0].map((link) => link.dest)).toEqual(["cite.vaswani"]);
});
