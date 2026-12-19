"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");
let loader: Promise<PdfJs> | null = null;

/** Load pdf.js only in the browser, once, with its worker served from /public. */
export function loadPdfJs(): Promise<PdfJs> {
  loader ??= import("pdfjs-dist").then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
    return pdfjs;
  });
  return loader;
}

export interface PageSize {
  width: number;
  height: number;
}

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  sizes: PageSize[];
  destroy: () => Promise<void>;
}

export async function openPdf(url: string): Promise<OpenedPdf> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ url });
  const doc = await task.promise;
  const sizes: PageSize[] = [];
  for (let number = 1; number <= doc.numPages; number += 1) {
    const page = await doc.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    sizes.push({ width: viewport.width, height: viewport.height });
  }
  return { doc, sizes, destroy: () => task.destroy() };
}
