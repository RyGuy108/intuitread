// The requests a page always starts with, sent before the page needs them: from a small script in
// <head> while the app's own code is still being started, or as the pointer rests on a paper.
// `send` in api.ts then picks up the answers. On a paper's page it also starts opening the PDF,
// which `openPaperPdf` in ahead.ts picks up.

import type { PDFDocumentLoadingTask, PDFWorker } from "pdfjs-dist";

declare global {
  interface Window {
    __early?: Record<string, { at: number; answer: Promise<Response> }>;
    /** `broken` fails if the viewer's worker can't run, as then nothing else is heard from it. */
    __pdf?: { paperId: string; opening: Promise<PDFDocumentLoadingTask>; broken?: Promise<never> };
    /** The viewer's worker that was started early, for the papers opened after this one too. */
    __pdfWorker?: PDFWorker;
  }
}

/** Answers older than this are asked for again, as something may have changed since. */
const KEPT_MS = 10_000;

/** Where pdf.js finds what only some papers need, copied into /public by scripts/copy-pdf-worker.mjs. */
export const PDF_FILES = {
  wasmUrl: "/pdfjs/wasm/",
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  cMapUrl: "/pdfjs/cmaps/",
  iccUrl: "/pdfjs/iccs/",
};

const ofPaper = (paperId: string) => ["", "/highlights", "/margin-notes", "/backlinks", "/chat"].map((part) => `/papers/${paperId}${part}`);

/**
 * Runs inline in <head>, so it is free of imports. It must never throw.
 *
 * On a paper's page the PDF viewer's worker is started here too: starting it takes longer than
 * anything else, and it runs beside the page while the app's own code is still being read.
 */
export function earlyScript(api: string): string {
  return `(function(){try{
var q,a=${JSON.stringify(api)},p=location.pathname,m=/^\\/papers\\/([\\w-]+)\\/?$/.exec(p),u=[],e=window.__early={};
if(m)u=["/account"].concat(${JSON.stringify(ofPaper("ID"))}.map(function(x){return x.replace("ID",m[1])}));
else if(p==="/")u=["/account","/folders","/papers","/reading-maps","/web-links"];
u.forEach(function(x){var r=fetch(a+x,{credentials:"include"});r.catch(function(){});if(m&&x==="/papers/"+m[1]){q=r.then(function(r){return r.clone().json();});q.catch(function(){});}e[x]={at:performance.now(),answer:r};});
if(!m)return;
var w=new Worker("/pdf.worker.min.mjs",{type:"module"});
var b=new Promise(function(_,no){w.onerror=function(){w=null;delete window.__pdfWorker;no(new Error("The PDF viewer did not start."));};});
b.catch(function(){});
var o=import("/pdf.min.mjs").then(function(l){
if(!w)throw new Error("No worker.");
var k=window.__pdfWorker=new l.PDFWorker({port:w});
var t=l.getDocument(Object.assign({url:a+"/papers/"+m[1]+"/pdf",withCredentials:true,worker:k},${JSON.stringify(PDF_FILES)}));
Promise.all([t.promise,q]).then(function(d){
var n=+new URLSearchParams(location.search).get("page")||d[1].last_page||1;
return d[0].getPage(Math.min(n,d[0].numPages)).then(function(g){return g.getOperatorList();});
}).catch(function(){});
return t;});
o.catch(function(){});
window.__pdf={paperId:m[1],opening:o,broken:b};
}catch(e){}})();`;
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
