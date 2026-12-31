"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useMemo, useState } from "react";

import { cropFigure, cropObject, type Crop } from "@/lib/crops";
import { findCaptions, missingLabels, type CaptionEntry } from "@/lib/gallery";
import type { PaperObject } from "@/lib/objects";
import type { PageSize } from "@/lib/pdf";
import type { Block } from "@/lib/structure";

/**
 * Cut every figure and table out ahead of time, one after the other, in the Figures view's order,
 * and then the equations the text refers to, so their previews open at once.
 */
export async function prepareFigures(
  doc: PDFDocumentProxy,
  sizes: PageSize[],
  structure: Block[][],
  mentioned: PaperObject[],
  stopped: () => boolean,
): Promise<void> {
  for (const entry of findCaptions(structure, sizes)) {
    if (stopped()) return;
    await cropFigure(doc, entry).catch(() => null);
  }
  for (const object of mentioned.filter((each) => each.kind === "equation").sort((a, b) => a.page - b.page)) {
    if (stopped()) return;
    await cropObject(doc, object).catch(() => null);
  }
}

interface GalleryProps {
  doc: PDFDocumentProxy | null;
  sizes: PageSize[];
  structure: Block[][] | null;
  onJump: (page: number) => void;
  /** Explain a figure from its picture, in the Ask tab. */
  onExplain: (image: string, page: number, label: string, text: string) => void;
  /** Attach a figure to the chat box, for a question of the reader's own. */
  onAsk: (image: string, page: number, label: string, text: string) => void;
  /** Keep a figure open in the side panel while reading. */
  onKeep: (label: string) => void;
  /** Put a figure in the notebook. */
  onNotebook: (entry: CaptionEntry, crop: Crop) => void;
}

/** Load the pictures in order and show each as it arrives: null for one that could not be cut out. */
function useCrops(doc: PDFDocumentProxy | null, items: CaptionEntry[]) {
  // Images belong to one list of items; a new list starts empty.
  const [state, setState] = useState<{ items: CaptionEntry[]; images: Array<Crop | null | undefined> }>({ items, images: [] });
  useEffect(() => {
    if (!doc || !items.length) return;
    let cancelled = false;
    void (async () => {
      for (let index = 0; index < items.length; index += 1) {
        const image = await cropFigure(doc, items[index]).catch(() => null);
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

/** Every figure and table in the paper, as a grid that takes the place of the pages. */
export function FiguresView({ doc, sizes, structure, onJump, onExplain, onAsk, onKeep, onNotebook, onBack }: GalleryProps & { onBack: () => void }) {
  const [filter, setFilter] = useState<"all" | "figure" | "table">("all");
  const entries = useMemo(() => (structure ? findCaptions(structure, sizes) : []), [structure, sizes]);
  const images = useCrops(doc, entries);
  const missing = useMemo(() => missingLabels(entries), [entries]);
  const incomplete = entries.filter((e, index) => e.source === "mention" || images[index] === null).length + missing.length;
  const tables = entries.filter((e) => e.kind === "table").length;
  const figures = entries.length - tables;
  const shown = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => filter === "all" || entry.kind === filter);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !(event.target as HTMLElement).closest("input, textarea, select")) onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  return (
    <section className="figuresView" aria-labelledby="figures-heading">
      <div className="figuresHead">
        <button className="textButton quiet backLink" onClick={onBack}>
          ← Back to paper
        </button>
        <div className="figuresTitle">
          <h2 id="figures-heading">
            Figures and tables <span className="headingCount">{entries.length || ""}</span>
          </h2>
          {tables > 0 && figures > 0 && (
            <span className="segmented" role="group" aria-label="Show">
              {(["all", "figure", "table"] as const).map((value) => (
                <button key={value} className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                  {value === "all" ? `All ${entries.length}` : value === "figure" ? `Figures ${figures}` : `Tables ${tables}`}
                </button>
              ))}
            </span>
          )}
        </div>
      </div>
      {!structure || !doc ? (
        <Reading />
      ) : entries.length === 0 ? (
        <p className="hint">
          No figure or table captions were found in this paper&apos;s text. Scanned PDFs have no text to read; use Snip (S) on
          the page instead.
        </p>
      ) : (
        <>
        {incomplete > 0 && (
          <p className="galleryNotice" role="note">
            {incomplete === 1 ? "One figure or table" : `${incomplete} figures or tables`} couldn&apos;t be cut out of the PDF
            {missing.length > 0 && <> ({missing.join(", ")} was never found in the text)</>}. Each one still links to its page; use
            Snip (S) there to ask about it.
          </p>
        )}
        <ol className="figureGrid">
          {shown.map(({ entry, index }) => (
            <li key={entry.label} className="figureCard">
              <button className="figureImage" onClick={() => onJump(entry.page)} title={`Go to ${entry.label} on page ${entry.page}`}>
                {images[index] ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
                  <img src={images[index]!.src} alt={entry.label} />
                ) : images[index] === null ? (
                  <span className="hint">
                    {entry.source === "mention"
                      ? `Its caption couldn't be read. First mentioned on page ${entry.page}.`
                      : `Couldn't cut this one out. It's on page ${entry.page}.`}
                  </span>
                ) : (
                  <span className="galleryPlaceholder" aria-hidden />
                )}
              </button>
              <div className="figureMeta">
                <span className="figureLabel">{entry.label}</span>
                {entry.caption && (
                  <p className="figureCaption" title={entry.caption}>
                    {withoutLabel(entry.caption, entry.label)}
                  </p>
                )}
                <div className="figureActions">
                  <button className="textButton" onClick={() => onJump(entry.page)}>
                    {entry.source === "mention" ? `Go to first mention, page ${entry.page}` : `Go to page ${entry.page}`}
                  </button>
                  {images[index] && (
                    <>
                      <button className="textButton quiet" onClick={() => onExplain(images[index]!.src, entry.page, entry.label, entry.caption)}>
                        Explain
                      </button>
                      <button className="textButton quiet" onClick={() => onAsk(images[index]!.src, entry.page, entry.label, entry.caption)}>
                        Ask about it
                      </button>
                      <button className="textButton quiet keepButton" onClick={() => onKeep(entry.label)} title="Show it in the side panel while you read">
                        Keep open
                      </button>
                      <button className="textButton quiet" onClick={() => onNotebook(entry, images[index]!)}>
                        Add to notebook
                      </button>
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ol>
        </>
      )}
    </section>
  );
}

/** "Figure 2: (left) Scaled…" under a "Figure 2" label reads as "(left) Scaled…". A badly encoded "|" reads as "j". */
export function withoutLabel(caption: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return caption.replace(new RegExp(`^\\s*${escaped}\\s*(?:[:.|]|j(?=\\s))?\\s*`, "i"), "") || caption;
}
