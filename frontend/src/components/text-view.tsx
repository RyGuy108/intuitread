"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useMemo, useRef, useState } from "react";

import { segmentBlocks, type Segment } from "@/lib/anchors";
import type { Highlight, MarginNote } from "@/lib/api";
import type { Box } from "@/lib/geometry";
import type { PageSize } from "@/lib/pdf";
import { figureBoxes, inkGrid } from "@/lib/regions";
import { isProse, type Block } from "@/lib/structure";

import { Markdown } from "./markdown";
import { HighlightTip } from "./pdf-page";

/** Scale of the hidden page render used to crop equations and figures. */
const CROP_SCALE = 2;

interface TextViewProps {
  doc: PDFDocumentProxy;
  sizes: PageSize[];
  pages: Block[][];
  scale: number;
  paragraphMode: boolean;
  highlights: Highlight[];
  notes: MarginNote[];
  onParagraph: (page: number, text: string, y: number) => void;
  onVisual: (page: number, image: string, text: string, y: number, label: string) => void;
  onHighlightNote: (highlight: Highlight, note: string) => void;
  onHighlightDelete: (highlight: Highlight) => void;
}

/**
 * The paper as plain, reflowed text: headings, paragraphs, and equations and figures cropped from
 * the PDF as images. Selecting text here is ordinary web-page selection, so it never jumps.
 */
export function TextView(props: TextViewProps) {
  return (
    <div className="textView" style={{ fontSize: `${Math.round(16 * props.scale)}px` }}>
      {props.pages.map((blocks, index) => (
        <TextPage
          key={index}
          {...props}
          pageNumber={index + 1}
          size={props.sizes[index]}
          blocks={blocks}
          highlights={props.highlights.filter((h) => h.page_number === index + 1)}
          notes={props.notes.filter((n) => n.page_number === index + 1)}
        />
      ))}
    </div>
  );
}

interface Visual {
  blocks: Block[];
  images: Record<number, string>;
}

function TextPage(
  props: TextViewProps & { pageNumber: number; size: PageSize; blocks: Block[] },
) {
  const { doc, pageNumber, size, highlights, notes } = props;
  const section = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [visual, setVisual] = useState<Visual | null>(null);
  const [tip, setTip] = useState<{ id: string; top: number; left: number; pinned: boolean } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const element = section.current;
    if (!element) return;
    // The pages scroll inside their own container, so it must be the root for the margin to apply.
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setVisible(true), {
      root: element.closest(".pages"),
      rootMargin: "1200px 0px",
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Render the page off screen once, to find figures and crop them and the equations.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: CROP_SCALE });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
      } catch {
        return;
      }
      if (cancelled) return;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return;
      const textBoxes = props.blocks
        .filter((b) => b.box.bottom - b.box.top < size.height * 0.4)
        .map((b) => b.box);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const grid = inkGrid(pixels, canvas.width, canvas.height, 4, 1 / CROP_SCALE, textBoxes);
      const figures = figureBoxes(grid, size.width);
      const blocks = withFigures(props.blocks, figures);
      const images: Record<number, string> = {};
      blocks.forEach((block, index) => {
        if (block.kind === "equation" || block.kind === "figure") {
          const image = crop(canvas, block.box, size);
          if (image) images[index] = image;
        }
      });
      setVisual({ blocks, images });
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, doc, pageNumber, size, props.blocks]);

  const blocks = visual?.blocks ?? props.blocks;
  const segments = useMemo(
    () =>
      segmentBlocks(
        blocks.map((b) => (b.kind === "figure" || b.kind === "equation" ? "" : b.text)),
        highlights.map((h) => ({ id: h.id, quote: h.quote })),
      ),
    [blocks, highlights],
  );

  // Each margin note goes after the block it sat beside on the PDF page.
  const notesAfter = new Map<number, MarginNote[]>();
  for (const note of notes) {
    let index = -1;
    blocks.forEach((block, i) => {
      if (block.box.top / size.height <= note.y + 0.01) index = i;
    });
    notesAfter.set(index, [...(notesAfter.get(index) ?? []), note]);
  }

  function showTip(mark: HTMLElement | null, pinned = false) {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (!mark) {
      hideTimer.current = setTimeout(() => setTip((current) => (current?.pinned ? current : null)), 250);
      return;
    }
    const page = section.current!.getBoundingClientRect();
    const rect = mark.getBoundingClientRect();
    setTip({
      id: mark.dataset.highlight!,
      top: rect.bottom - page.top + 6,
      left: Math.min(rect.left - page.left, page.width - 300),
      pinned,
    });
  }

  const tipHighlight = highlights.find((h) => h.id === tip?.id);
  const y = (block: Block) => block.box.top / size.height;

  return (
    <section
      ref={section}
      className={`textPage ${props.paragraphMode ? "mode-paragraph" : ""}`}
      data-page={pageNumber}
      aria-label={`Page ${pageNumber}`}
      onMouseOver={(event) => {
        const mark = (event.target as HTMLElement).closest<HTMLElement>("mark[data-highlight]");
        if (mark) showTip(mark, tip?.pinned && tip.id === mark.dataset.highlight);
      }}
      onMouseOut={(event) => {
        if ((event.target as HTMLElement).closest("mark[data-highlight]")) showTip(null);
      }}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        const mark = target.closest<HTMLElement>("mark[data-highlight]");
        if (mark && window.getSelection()?.isCollapsed && !props.paragraphMode) {
          showTip(mark, true);
          return;
        }
        if (!props.paragraphMode) return;
        const element = target.closest<HTMLElement>("[data-block]");
        if (!element) return;
        const block = blocks[Number(element.dataset.block)];
        if (block && block.kind !== "figure" && block.kind !== "equation") {
          props.onParagraph(pageNumber, block.text, y(block));
        }
      }}
    >
      <p className="textPageLabel" aria-hidden>
        Page {pageNumber}
      </p>
      {(notesAfter.get(-1) ?? []).map((note) => (
        <NoteCard key={note.id} note={note} />
      ))}
      {blocks.map((block, index) => {
        const image = visual?.images[index];
        const content = <Segments segments={segments[index]} highlights={highlights} />;
        let element: React.ReactNode;
        if (block.kind === "figure" || block.kind === "equation") {
          const label = block.kind === "figure" ? "Figure or table" : "Equation";
          element = (
            <figure className={`tv${block.kind === "figure" ? "Figure" : "Equation"}`} data-block={index}>
              <button
                className="visualButton"
                title={`Explain this ${block.kind === "figure" ? "figure" : "equation"}`}
                disabled={!image}
                onClick={() => image && props.onVisual(pageNumber, image, block.text, y(block), label)}
              >
                {image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image}
                    alt={block.kind === "figure" ? `Figure on page ${pageNumber}` : block.text || "Equation"}
                    style={{ width: `${((block.box.right - block.box.left) / size.width) * 100}%` }}
                  />
                ) : (
                  <code>{block.text || "Loading figure…"}</code>
                )}
                <span className="visualHint">Explain</span>
              </button>
            </figure>
          );
        } else if (block.kind === "title") {
          element = <h2 className="tvTitle" data-block={index}>{content}</h2>;
        } else if (block.kind === "heading") {
          element =
            block.level === 2 ? (
              <h4 className="tvHeading" data-block={index}>{content}</h4>
            ) : (
              <h3 className="tvHeading" data-block={index}>{content}</h3>
            );
        } else {
          element = <p data-block={index}>{content}</p>;
        }
        return (
          <div key={index} className="tvBlock">
            {element}
            {(notesAfter.get(index) ?? []).map((note) => (
              <NoteCard key={note.id} note={note} />
            ))}
          </div>
        );
      })}
      {!blocks.length && (
        <p className="hint">No text on this page. It may be a scanned image: switch to the PDF view.</p>
      )}
      {tipHighlight && tip && (
        <HighlightTip
          key={tipHighlight.id}
          highlight={tipHighlight}
          top={tip.top}
          left={tip.left}
          pinned={tip.pinned}
          onEnter={() => hideTimer.current && clearTimeout(hideTimer.current)}
          onLeave={() => showTip(null)}
          onPin={() => setTip({ ...tip, pinned: true })}
          onCancelEdit={() => undefined}
          onClose={() => setTip(null)}
          onSave={(note) => props.onHighlightNote(tipHighlight, note)}
          onDelete={() => {
            setTip(null);
            props.onHighlightDelete(tipHighlight);
          }}
        />
      )}
    </section>
  );
}

function Segments({ segments, highlights }: { segments: Segment[] | undefined; highlights: Highlight[] }) {
  if (!segments) return null;
  return (
    <>
      {segments.map((segment, index) => {
        if (!segment.mark) return segment.text;
        const highlight = highlights.find((h) => h.id === segment.mark);
        return (
          <mark
            key={index}
            data-highlight={segment.mark}
            className={`tvMark hl-${highlight?.color ?? "yellow"} ${highlight?.note ? "hasNote" : ""}`}
          >
            {segment.text}
          </mark>
        );
      })}
    </>
  );
}

function NoteCard({ note }: { note: MarginNote }) {
  return (
    <aside className="tvNote" aria-label="Margin note">
      <Markdown text={note.text} />
    </aside>
  );
}

const CAPTION = /^(fig(ure)?|table|tab)\.?\s*\d/i;

/**
 * Insert figures in reading order. Short bits of text around a figure (axis labels, tick values,
 * legends) are folded into it; the figure goes just before its caption when it has one.
 */
function withFigures(blocks: Block[], found: Box[]): Block[] {
  if (!found.length) return blocks;
  const overlapsX = (a: Box, b: Box) => Math.min(a.right, b.right) > Math.max(a.left, b.left);
  const gapY = (a: Box, b: Box) => Math.max(a.top - b.bottom, b.top - a.bottom, 0);
  const absorbable = (block: Block) =>
    (block.kind === "paragraph" || block.kind === "equation") &&
    !CAPTION.test(block.text) &&
    !isProse(block.text) &&
    block.text.length < 80;
  let rest = [...blocks];
  const figures = found.map((box) => ({ ...box }));
  for (const figure of figures) {
    let grew = true;
    while (grew) {
      grew = false;
      rest = rest.filter((block) => {
        const center = { x: (block.box.left + block.box.right) / 2, y: (block.box.top + block.box.bottom) / 2 };
        const inside =
          center.x >= figure.left && center.x <= figure.right && center.y >= figure.top && center.y <= figure.bottom;
        const touching = absorbable(block) && overlapsX(block.box, figure) && gapY(block.box, figure) < 24;
        if (!inside && !touching) return true;
        figure.left = Math.min(figure.left, block.box.left);
        figure.right = Math.max(figure.right, block.box.right);
        figure.top = Math.min(figure.top, block.box.top);
        figure.bottom = Math.max(figure.bottom, block.box.bottom);
        grew = true;
        return false;
      });
    }
  }
  const result = [...rest];
  for (const figure of figures.sort((a, b) => a.top - b.top)) {
    const block: Block = { kind: "figure", text: "", box: figure };
    let at = result.findIndex(
      (other) =>
        CAPTION.test(other.text) &&
        overlapsX(other.box, figure) &&
        other.box.top >= figure.top &&
        other.box.top - figure.bottom < 60,
    );
    if (at === -1) {
      at = result.findIndex(
        (other) => other.kind !== "figure" && other.box.top >= figure.top && overlapsX(other.box, figure),
      );
    }
    if (at === -1) result.push(block);
    else result.splice(at, 0, block);
  }
  return result;
}

function crop(canvas: HTMLCanvasElement, box: Box, size: PageSize): string | null {
  const pad = 3;
  const left = Math.max(0, box.left - pad) * CROP_SCALE;
  const top = Math.max(0, box.top - pad) * CROP_SCALE;
  const right = Math.min(size.width, box.right + pad) * CROP_SCALE;
  const bottom = Math.min(size.height, box.bottom + pad) * CROP_SCALE;
  const out = document.createElement("canvas");
  out.width = Math.round(right - left);
  out.height = Math.round(bottom - top);
  const context = out.getContext("2d");
  if (!context || out.width < 2 || out.height < 2) return null;
  context.drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}
