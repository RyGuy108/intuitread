"use client";

import { api, LEVELS, pdfUrl, type Level } from "./api";
import { readDraft } from "./drafts";
import { askEarly } from "./early";
import { opened, startOpening, startViewer, type OpenedPdf } from "./pdf";

/** The reading level last picked in the toolbar. */
export function storedLevel(): Level {
  if (typeof window === "undefined") return "undergrad";
  const stored = readDraft("intuitread.level");
  return LEVELS.find((l) => l.value === stored)?.value ?? "undergrad";
}

const fetched = new Set<string>();

/** Put a paper's PDF in the browser's cache, once, so that opening the paper skips the download. */
export function fetchPdfAhead(paperId: string): void {
  if (fetched.has(paperId)) return;
  fetched.add(paperId);
  void fetch(pdfUrl(paperId), { priority: "low", credentials: "include" })
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.arrayBuffer();
    })
    .catch(() => fetched.delete(paperId)); // the reader downloads it, and says what is wrong
}

/** Load the PDF viewer's code before the first paper is opened. */
export function loadViewerAhead(): void {
  void startViewer().catch(() => undefined);
}

const drop = (pdf: Window["__pdf"]) => void pdf?.opening.then((task) => task.destroy()).catch(() => undefined);

/** The pointer has to rest on a paper this long, so that passing over a list opens nothing. */
const REST_MS = 60;
let resting: ReturnType<typeof setTimeout> | undefined;

/** The reader is about to open a paper: get everything its page starts with. Uses no AI. */
export function readyPaper(paperId: string, page = 1): void {
  fetchPdfAhead(paperId);
  clearTimeout(resting);
  resting = setTimeout(() => {
    askEarly(api, paperId);
    if (window.__pdf?.paperId === paperId) return;
    drop(window.__pdf);
    window.__pdf = { paperId, opening: startOpening(pdfUrl(paperId)) };
    // Reading the page it opens at once brings in its fonts, which drawing it then has at hand.
    window.__pdf.opening
      .then((task) => task.promise)
      .then((doc) => doc.getPage(Math.min(page, doc.numPages)))
      .then((first) => first.getOperatorList())
      .catch(() => undefined);
  }, REST_MS);
}

/** A paper's PDF: the one that began to open early, once, or else opened now. */
export function openPaperPdf(paperId: string): Promise<OpenedPdf> {
  clearTimeout(resting);
  const early = window.__pdf;
  delete window.__pdf;
  const open = () => startOpening(pdfUrl(paperId)).then(opened);
  if (early?.paperId === paperId) {
    const opening = early.opening.then(opened);
    return (early.broken ? Promise.race([opening, early.broken]) : opening).catch(open);
  }
  drop(early);
  return open();
}

/** Run something once the browser has nothing better to do. Returns how to call it off. */
export function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 4000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 500); // Safari
  return () => window.clearTimeout(id);
}
