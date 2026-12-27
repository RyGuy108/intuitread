// The requests a page always starts with, sent before the page needs them: from a small script in
// <head> while the app's own code is still being started, or as the pointer rests on a paper.
// `send` in api.ts then picks up the answers. On a paper's page it also starts opening the PDF,
// which `openPaperPdf` in ahead.ts picks up.

import type { PDFDocumentLoadingTask } from "pdfjs-dist";

declare global {
  interface Window {
    __early?: Record<string, { at: number; answer: Promise<Response> }>;
    __pdf?: { paperId: string; opening: Promise<PDFDocumentLoadingTask> };
  }
}

/** Answers older than this are asked for again, as something may have changed since. */
const KEPT_MS = 10_000;

const ofPaper = (paperId: string) => ["", "/highlights", "/margin-notes", "/backlinks", "/chat"].map((part) => `/papers/${paperId}${part}`);

/** Runs inline in <head>, so it is free of imports. It must never throw. */
export function earlyScript(api: string): string {
  return `(function(){try{var a=${JSON.stringify(api)},p=location.pathname,m=/^\\/papers\\/([\\w-]+)\\/?$/.exec(p),u=[];if(m){var b="/papers/"+m[1];u=["/account"].concat(${JSON.stringify(ofPaper("ID"))}.map(function(x){return x.replace("ID",m[1])}));var l=document.createElement("link");l.rel="modulepreload";l.href="/pdf.worker.min.mjs";document.head.appendChild(l);window.__pdf={paperId:m[1],opening:import("/pdf.min.mjs").then(function(l){l.GlobalWorkerOptions.workerSrc=l.GlobalWorkerOptions.workerSrc||"/pdf.worker.min.mjs";var t=l.getDocument({url:a+b+"/pdf",withCredentials:true});t.promise.catch(function(){});return t;})};window.__pdf.opening.catch(function(){});}else if(p==="/"){u=["/account","/folders","/papers","/reading-maps","/web-links"];}var e=window.__early={};u.forEach(function(x){var r=fetch(a+x,{credentials:"include"});r.catch(function(){});e[x]={at:performance.now(),answer:r};});}catch(e){}})();`;
}

/** Ask for what a paper's page starts with, before it is opened. */
export function askEarly(api: string, paperId: string): void {
  const early = (window.__early ??= {});
  for (const path of ofPaper(paperId)) {
    if (early[path] && performance.now() - early[path].at < KEPT_MS) continue;
    const answer = fetch(`${api}${path}`, { credentials: "include" });
    answer.catch(() => undefined);
    early[path] = { at: performance.now(), answer };
  }
}

/** Something is being changed, so answers from before that no longer count. */
export function forgetEarly(): void {
  if (typeof window !== "undefined") window.__early = {};
}

/** The answer to a request the page sent early, once. Null when there is none to use. */
export async function takeEarly(path: string): Promise<Response | null> {
  if (typeof window === "undefined") return null;
  const waiting = window.__early?.[path];
  if (!waiting) return null;
  delete window.__early![path];
  if (performance.now() - waiting.at > KEPT_MS) return null;
  const response = await waiting.answer.catch(() => null);
  // Anything but a plain answer is asked for again, so that it is handled in one place.
  return response?.ok ? response : null;
}
