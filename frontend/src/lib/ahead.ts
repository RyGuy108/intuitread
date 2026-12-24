"use client";

import { LEVELS, pdfUrl, type Level } from "./api";
import { loadPdfJs } from "./pdf";

/** The reading level picked in the toolbar, for what is written before the reader asks. */
export function storedLevel(): Level {
  if (typeof window === "undefined") return "undergrad";
  const stored = window.localStorage.getItem("intuitread.level");
  return LEVELS.find((l) => l.value === stored)?.value ?? "undergrad";
}

const fetched = new Set<string>();

/** Put a paper's PDF in the browser's cache, once, so that opening the paper skips the download. */
export function fetchPdfAhead(paperId: string): void {
  if (fetched.has(paperId)) return;
  fetched.add(paperId);
  void fetch(pdfUrl(paperId), { priority: "low" })
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.arrayBuffer();
    })
    .catch(() => fetched.delete(paperId)); // the reader downloads it, and says what is wrong
}

/** Load the PDF viewer's code before the first paper is opened. */
export function loadViewerAhead(): void {
  void loadPdfJs().catch(() => undefined);
  void fetch("/pdf.worker.min.mjs", { priority: "low" }).catch(() => undefined);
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
