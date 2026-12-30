"use client";

import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker } from "pdfjs-dist";

import { PDF_FILES } from "./early";
import { structurePages, toRawItems, type Block, type OutlineEntry, type RawItem } from "./structure";

type PdfJs = typeof import("pdfjs-dist");

/** Copied into /public by scripts/copy-pdf-worker.mjs. */
const PDFJS_URL = "/pdf.min.mjs";
let loader: Promise<PdfJs> | null = null;
// Started once and shared by the papers opened after the first, as starting it takes longer than
// reading a paper's first page.
let worker: PDFWorker | null = null;

/** Load pdf.js only in the browser, once, with its worker served from /public. */
export function loadPdfJs(): Promise<PdfJs> {
  loader ??= (import(/* turbopackIgnore: true */ PDFJS_URL) as Promise<PdfJs>).then((pdfjs) => {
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

/** Have the viewer and its worker running before a paper is opened. */
export async function startViewer(): Promise<PDFWorker> {
  const pdfjs = await loadPdfJs();
  // The one that began with the page, if it did. Not kept here, as it may turn out not to run.
  return window.__pdfWorker ?? (worker ??= new pdfjs.PDFWorker());
}

export async function startOpening(url: string): Promise<PDFDocumentLoadingTask> {
  const running = await startViewer();
  const task = (await loadPdfJs()).getDocument({ url, withCredentials: true, worker: running, ...PDF_FILES });
  task.promise.catch(() => undefined); // said where the paper is shown
  return task;
}

export async function opened(task: PDFDocumentLoadingTask): Promise<OpenedPdf> {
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
  const pages: RawItem[][] = [];
  for (let number = 1; number <= doc.numPages; number += 1) {
    const page = await doc.getPage(number);
    const content = await page.getTextContent();
    pages.push(toRawItems(content.items, sizes[number - 1].height, page.getViewport({ scale: 1 }).transform));
  }
  return structurePages(pages);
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
