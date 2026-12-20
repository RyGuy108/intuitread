"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useMemo, useState } from "react";

import { findCaptions, findEquations, trimToInk, type CaptionEntry, type EquationEntry } from "@/lib/gallery";
import type { Box } from "@/lib/geometry";
import type { PageSize } from "@/lib/pdf";
import type { Block } from "@/lib/structure";

/** Crops are rendered at this many pixels per PDF unit: sharp on high-density screens. */
const CROP_SCALE = 2.5;

// Crops by document and region, so switching tabs or papers back and forth renders nothing twice.
const crops = new WeakMap<PDFDocumentProxy, Map<string, Promise<string | null>>>();

async function renderPage(doc: PDFDocumentProxy, pageNumber: number): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: CROP_SCALE });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
  return canvas;
}

// One rendered page at a time is kept: the gallery walks the paper page by page.
let lastPage: { doc: PDFDocumentProxy; page: number; canvas: Promise<HTMLCanvasElement> } | null = null;

function pageCanvas(doc: PDFDocumentProxy, page: number): Promise<HTMLCanvasElement> {
  if (lastPage?.doc !== doc || lastPage.page !== page) lastPage = { doc, page, canvas: renderPage(doc, page) };
  return lastPage.canvas;
}

/** A PNG of one region of a page, trimmed to its ink when `trim` is set. */
function crop(doc: PDFDocumentProxy, page: number, box: Box, trim: boolean): Promise<string | null> {
  let byDoc = crops.get(doc);
  if (!byDoc) crops.set(doc, (byDoc = new Map()));
  const key = `${page}:${box.left},${box.top},${box.right},${box.bottom}:${trim}`;
  let found = byDoc.get(key);
  if (!found) {
    found = pageCanvas(doc, page).then((canvas) => {
      const x = Math.max(0, Math.floor(box.left * CROP_SCALE));
      const y = Math.max(0, Math.floor(box.top * CROP_SCALE));
      let region = {
        x,
        y,
        w: Math.min(canvas.width, Math.ceil(box.right * CROP_SCALE)) - x,
        h: Math.min(canvas.height, Math.ceil(box.bottom * CROP_SCALE)) - y,
      };
      if (region.w <= 0 || region.h <= 0) return null;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return null;
      if (trim) {
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const inked = trimToInk(pixels, canvas.width, region);
        if (!inked || inked.h < 12) return null;
        region = inked;
      }
      const out = document.createElement("canvas");
      out.width = region.w;
      out.height = region.h;
      out.getContext("2d")?.drawImage(canvas, region.x, region.y, region.w, region.h, 0, 0, region.w, region.h);
      return out.toDataURL("image/png");
    });
    byDoc.set(key, found);
  }
  return found;
}

interface GalleryProps {
  doc: PDFDocumentProxy | null;
  sizes: PageSize[];
  structure: Block[][] | null;
  onJump: (page: number) => void;
  /** Explain a figure or equation from its picture, in the chat. */
  onExplain: (image: string, page: number, label: string, text: string) => void;
}

/** Load crops in order, a few at a time, and show each as it arrives. */
function useCrops<T>(doc: PDFDocumentProxy | null, items: T[], toCrop: (item: T) => [number, Box, boolean]) {
  // Images belong to one list of items; a new list starts empty.
  const [state, setState] = useState<{ items: T[]; images: Array<string | null | undefined> }>({ items, images: [] });
  useEffect(() => {
    if (!doc || !items.length) return;
    let cancelled = false;
    void (async () => {
      for (let index = 0; index < items.length; index += 1) {
        const [page, box, trim] = toCrop(items[index]);
        const image = await crop(doc, page, box, trim).catch(() => null);
        if (cancelled) return;
        setState((current) => {
          const next = current.items === items ? current.images.slice() : [];
          next[index] = image;
          return { items, images: next };
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // toCrop is a pure function of each item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, items]);
  return state.items === items ? state.images : [];
}

function Reading() {
  return (
    <p className="turnStatus" role="status">
      <span className="spinner" aria-hidden />
      Reading the paper…
    </p>
  );
}

export function FiguresPanel({ doc, sizes, structure, onJump, onExplain }: GalleryProps) {
  const [filter, setFilter] = useState<"all" | "figure" | "table">("all");
  const entries = useMemo(() => (structure ? findCaptions(structure, sizes) : []), [structure, sizes]);
  const images = useCrops<CaptionEntry>(doc, entries, (entry) => [entry.page, entry.box, true]);
  if (!structure || !doc) return <Reading />;
  const tables = entries.filter((e) => e.kind === "table").length;
  const shown = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => filter === "all" || entry.kind === filter);

  return (
    <div className="galleryPanel">
      <div className="chatHead">
        <span className="hint">
          {entries.length - tables} figure{entries.length - tables === 1 ? "" : "s"}, {tables} table{tables === 1 ? "" : "s"}.
          Click one to go to it.
        </span>
        {tables > 0 && entries.length > tables && (
          <span className="segmented" role="group" aria-label="Show">
            {(["all", "figure", "table"] as const).map((value) => (
              <button key={value} className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {value === "all" ? "All" : value === "figure" ? "Figures" : "Tables"}
              </button>
            ))}
          </span>
        )}
      </div>
      {entries.length === 0 && (
        <p className="hint">
          No figure or table captions were found in this paper&apos;s text. Scanned PDFs have no text to read; use Snip (S)
          on the page instead.
        </p>
      )}
      <ol className="galleryList">
        {shown.map(({ entry, index }) => (
          <li key={entry.label} className="galleryItem">
            <button className="galleryImage" onClick={() => onJump(entry.page)} title={`Go to ${entry.label} on page ${entry.page}`}>
              {images[index] ? (
                // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
                <img src={images[index]!} alt={entry.label} />
              ) : images[index] === null ? (
                <span className="hint">No picture found next to this caption.</span>
              ) : (
                <span className="galleryPlaceholder" aria-hidden />
              )}
            </button>
            <div className="galleryMeta">
              <strong>{entry.label}</strong>
              <button className="pageRef" onClick={() => onJump(entry.page)}>
                p. {entry.page}
              </button>
              {images[index] && (
                <button
                  className="button small pushRight"
                  onClick={() => onExplain(images[index]!, entry.page, entry.label, entry.caption)}
                  title="Explain this in the chat"
                >
                  Explain
                </button>
              )}
            </div>
            <p className="galleryCaption">{entry.caption}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function EquationsPanel({ doc, structure, onJump, onExplain }: GalleryProps) {
  const entries = useMemo(() => (structure ? findEquations(structure) : []), [structure]);
  const images = useCrops<EquationEntry>(doc, entries, (entry) => [entry.page, entry.box, false]);
  if (!structure || !doc) return <Reading />;
  const numbered = entries.some((e) => e.number);

  return (
    <div className="galleryPanel">
      <p className="hint">
        {entries.length
          ? `${entries.length} ${numbered ? "numbered " : ""}equation${entries.length === 1 ? "" : "s"}. Click one to go to it.`
          : "No display equations were found in this paper's text."}
      </p>
      <ol className="galleryList equations">
        {entries.map((entry, index) => {
          const label = entry.number ? `Equation (${entry.number})` : `Equation on p. ${entry.page}`;
          return (
            <li key={`${entry.page}-${index}`} className="galleryItem">
              <div className="galleryMeta">
                <strong>{entry.number ? `(${entry.number})` : "Unnumbered"}</strong>
                <button className="pageRef" onClick={() => onJump(entry.page)}>
                  p. {entry.page}
                </button>
                {images[index] && (
                  <button
                    className="button small pushRight"
                    onClick={() => onExplain(images[index]!, entry.page, label, entry.text)}
                    title="Explain this equation in the chat"
                  >
                    Explain
                  </button>
                )}
              </div>
              <button className="galleryImage" onClick={() => onJump(entry.page)} title={`Go to ${label}`}>
                {images[index] ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
                  <img src={images[index]!} alt={`${label}: ${entry.text}`} />
                ) : (
                  <span className="galleryPlaceholder small" aria-hidden />
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
