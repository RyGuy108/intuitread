"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";

import { structurePage, toRawItems, type Block, type OutlineEntry } from "./structure";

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
  const task = pdfjs.getDocument({ url, withCredentials: true });
  const doc = await task.promise;
  // Ask for every page at once: one round trip to the worker per page, in parallel, instead of
  // waiting for each page before asking for the next.
  const pages = await Promise.all(
    Array.from({ length: doc.numPages }, (_, index) => doc.getPage(index + 1)),
  );
  const sizes: PageSize[] = pages.map((page) => {
    const viewport = page.getViewport({ scale: 1 });
    return { width: viewport.width, height: viewport.height };
  });
  return { doc, sizes, destroy: () => task.destroy() };
}

/** Every page's text, grouped into reading blocks. */
export async function readStructure(doc: PDFDocumentProxy, sizes: PageSize[]): Promise<Block[][]> {
  const pages: Block[][] = [];
  for (let number = 1; number <= doc.numPages; number += 1) {
    const page = await doc.getPage(number);
    const content = await page.getTextContent();
    pages.push(structurePage(toRawItems(content.items, sizes[number - 1].height)));
  }
  return pages;
}

interface PdfOutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items: PdfOutlineNode[];
}

/** The PDF's own bookmarks, if it has any, flattened with their page numbers. */
export async function readOutline(doc: PDFDocumentProxy): Promise<OutlineEntry[]> {
  const roots = ((await doc.getOutline()) ?? []) as PdfOutlineNode[];
  const entries: OutlineEntry[] = [];
  async function walk(nodes: PdfOutlineNode[], level: number) {
    for (const node of nodes) {
      if (entries.length >= 200) return;
      try {
        const dest = typeof node.dest === "string" ? await doc.getDestination(node.dest) : node.dest;
        const target = dest?.[0];
        const index =
          typeof target === "number"
            ? target
            : target
              ? await doc.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0])
              : null;
        if (index !== null && node.title.trim()) {
          entries.push({ title: node.title.trim(), page: index + 1, level });
        }
      } catch {
        // a broken bookmark; skip it
      }
      if (level < 3 && node.items?.length) await walk(node.items, level + 1);
    }
  }
  await walk(roots, 1);
  return entries;
}
