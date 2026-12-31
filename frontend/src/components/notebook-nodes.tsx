"use client";

import type { Editor, NodeViewProps } from "@tiptap/react";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Crop } from "@/lib/crops";
import { authorsAndYear } from "@/lib/format";
import { NO_CITATIONS, signature, workFor, type CitedWork, type FormattedCitations, type Works } from "@/lib/notebook-citations";
import { drawFigure } from "@/lib/notebook-figures";
import { citationNode } from "@/lib/notebook-clips";
import {
  Citation,
  FigureNode,
  PassageNode,
  plainCitation,
  type CitationAttrs,
  type FigureAttrs,
  type PassageAttrs,
} from "@/lib/notebook-schema";
import { peek, type Peek } from "@/lib/notebook-peek";
import { readerNotes } from "@/lib/notebook-store";

import { withoutLabel } from "./gallery-panel";
import { ArrowRight, Grip, Trash } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";

export interface Place {
  paperId: string;
  page: number | null;
  quote: string | null;
}

interface NotebookView {
  cites: FormattedCitations;
  works: Works;
  /** Open a paper at a passage. */
  onOpen: (place: Place) => void;
  /** Show what stands behind the citation or passage at this place in the document. */
  onTrail?: (at: number) => void;
}
const NotebookContext = createContext<NotebookView>({ cites: NO_CITATIONS, works: new Map(), onOpen: () => undefined });
export const NotebookProvider = NotebookContext.Provider;

type AnyCited = Pick<CitationAttrs, "paperId" | "sourceId" | "page" | "quote" | "work"> & Partial<CitationAttrs>;

function useCitation(cited: AnyCited): { html: string | null; text: string; work: CitedWork | null; open: (() => void) | null } {
  const { cites, works, onOpen } = useContext(NotebookContext);
  const work = workFor(cited, works);
  const { paperId, page, quote } = cited;
  const address = work?.doi ? `https://doi.org/${work.doi}` : work?.source_url;
  return {
    html: cites.inText.get(signature(cited)) ?? null,
    text: plainCitation({ work, page: cited.showPage === false ? null : page }) || "(Unknown source)",
    work,
    open: paperId ? () => onOpen({ paperId, page, quote }) : address ? () => void window.open(address, "_blank", "noopener") : null,
  };
}

/** The words of a citation, which lead to the passage. */
function CitationLink({ cited, className = "" }: { cited: AnyCited; className?: string }) {
  const { html, text, open } = useCitation(cited);
  const shared = {
    className: `nbCite ${className}`,
    role: "link",
    tabIndex: -1,
    title: undefined,
    onClick: (event: React.MouseEvent) => {
      // With Shift or Ctrl the reader is selecting, not opening.
      if (event.shiftKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      open?.();
    },
  };
  // The HTML is from safeReferenceHtml, which keeps only italics, bold and raised text.
  return html ? <span {...shared} dangerouslySetInnerHTML={{ __html: html.replace(/\b(pp?\.) (?=\d)/g, "$1&nbsp;") }} /> : <span {...shared}>{text}</span>;
}

const CARD = 360;
/** A sentence is shown at about the size it has on a page at 120%. */
const PAGE_ZOOM = 1.15;

/** A citation that shows where it leads when the pointer rests on it. */
function Cited({ cited, always = false, children }: { cited: AnyCited; /** Selected with the keyboard, which has no pointer. */ always?: boolean; children?: (open: (() => void) | null) => React.ReactNode }) {
  const { open } = useCitation(cited);
  const anchor = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hover = (on: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setHovered(on), on ? 280 : 220);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setHovered(false);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <>
      <span ref={anchor} onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
        <CitationLink cited={cited} />
      </span>
      {(hovered || always) && (
        <Card anchor={anchor} cited={cited} onEnter={() => hover(true)} onLeave={() => hover(false)} onHide={hide}>
          {children?.(open) ?? <OpenButton cited={cited} open={open} />}
        </Card>
      )}
    </>
  );
}

function OpenButton({ cited, open }: { cited: AnyCited; open: (() => void) | null }) {
  if (!open) return null;
  return (
    <button type="button" className="textButton" onClick={open}>
      {cited.paperId ? (cited.quote ? "Open this passage" : cited.page ? `Open page ${cited.page}` : "Open the paper") : "Open the source"} <ArrowRight />
    </button>
  );
}

/** Shows what stands behind a citation or a passage, beside the writing. */
function TrailButton({ getPos }: Pick<NodeViewProps, "getPos">) {
  const { onTrail } = useContext(NotebookContext);
  if (!onTrail) return null;
  return (
    <button
      type="button"
      className="textButton quiet"
      data-leads-away
      onClick={() => {
        const at = getPos();
        if (at !== undefined) onTrail(at);
      }}
    >
      Show its trail
    </button>
  );
}

function CitationView({ node, editor, getPos, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const cited = node.attrs as CitationAttrs;
  const single = selected && editor.state.selection.to - editor.state.selection.from === 1;
  return (
    <NodeViewWrapper as="span" className={`nbCitation ${selected ? "selected" : ""}`} data-drag-handle="">
      <Cited cited={cited} always={single}>
        {(open) => (
          <>
            <OpenButton cited={cited} open={open} />
            <TrailButton getPos={getPos} />
            <button type="button" className="textButton quiet" onClick={() => updateAttributes({ narrative: !cited.narrative })}>
              {cited.narrative ? "Put the name in brackets" : "Name in the sentence"}
            </button>
            {cited.page && !cited.object && (
              <button type="button" className="textButton quiet" onClick={() => updateAttributes({ showPage: cited.showPage === false })}>
                {cited.showPage === false ? "Show the page" : "Hide the page"}
              </button>
            )}
            <button type="button" className="textButton quiet" onClick={deleteNode}>
              Remove
            </button>
          </>
        )}
      </Cited>
    </NodeViewWrapper>
  );
}

/** The picture of what is cited: undefined while it is drawn, null when it can't be. */
function usePeek({ paperId, page, quote, object }: AnyCited): Peek | null | undefined {
  const [found, setFound] = useState<Peek | null | undefined>(undefined);
  useEffect(() => {
    let stopped = false;
    peek({ paperId, page, quote, object }).then(
      (picture) => !stopped && setFound(picture),
      () => !stopped && setFound(null),
    );
    return () => {
      stopped = true;
    };
  }, [paperId, page, quote, object]);
  return found;
}

/** What a citation leads to: the paper, and the sentence on its page or the figure itself. */
function Card({
  anchor,
  cited,
  onEnter,
  onLeave,
  onHide,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  cited: AnyCited;
  onEnter: () => void;
  onLeave: () => void;
  onHide: () => void;
  children: React.ReactNode;
}) {
  const { work } = useCitation(cited);
  const picture = usePeek(cited);
  const notes = readerNotes.use();
  const note = cited.noteId ? notes?.find((each) => each.id === cited.noteId && each.text.trim()) : undefined;
  const width = Math.min(window.innerWidth - 16, picture ? Math.max(CARD, Math.min(600, Math.round(picture.width * PAGE_ZOOM) + 30)) : CARD);
  // A tall figure fits the window, whatever its shape.
  const shown = picture && Math.min(width - 30, (picture.width / picture.height) * Math.min(380, window.innerHeight * 0.45), picture.width * 2);
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<React.CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const box = anchor.current?.getBoundingClientRect();
    const height = card.current?.offsetHeight ?? 0;
    if (!box) return;
    const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
    const above = box.bottom + height + 14 > window.innerHeight && box.top > window.innerHeight - box.bottom;
    setPlace(above ? { left, bottom: window.innerHeight - box.top + 6 } : { left, top: box.bottom + 6 });
  }, [anchor, width, picture]);
  const where = [cited.object, cited.page && `page ${cited.page}`].filter(Boolean).join(", ");
  return createPortal(
    <div ref={card} className="nbCard" style={{ width, ...place }} onMouseEnter={onEnter} onMouseLeave={onLeave} onMouseDown={(event) => event.preventDefault()}>
      <p className="nbCardTitle">{work ? <MathText text={work.title} /> : "This source is no longer in your library"}</p>
      {work && <p className="nbCardBy">{authorsAndYear(work.authors, work.year)}</p>}
      {where && <p className="nbCardPlace">{where[0].toUpperCase() + where.slice(1)}</p>}
      {picture ? (
        <div className="nbPeek" style={{ width: shown! }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize */}
          <img src={picture.src} alt={cited.object ?? cited.quote ?? "Part of the page"} />
          {picture.marks.map((mark, index) => (
            <span key={index} style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%`, width: `${mark.w * 100}%`, height: `${mark.h * 100}%` }} aria-hidden />
          ))}
        </div>
      ) : (
        <>
          {cited.quote && <p className="nbCardQuote">{cited.quote}</p>}
          {cited.object && picture === undefined && (
            <p className="hint" role="status">
              <span className="spinner" aria-hidden /> Finding it in the paper…
            </p>
          )}
        </>
      )}
      {note && (
        <div className="nbCardNote">
          <Markdown text={note.text} />
        </div>
      )}
      <div className="nbCardActions" onClick={(event) => (event.target as Element).closest("[data-leads-away]") && onHide()}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function BlockTools({ children, onDelete, what }: { children?: React.ReactNode; onDelete: () => void; what: string }) {
  return (
    <span className="nbBlockTools" contentEditable={false}>
      {children}
      <span className="nbGrip" data-drag-handle="" title="Drag to move it" aria-hidden>
        <Grip />
      </span>
      <button type="button" className="iconButton small" onClick={onDelete} aria-label={`Remove this ${what}`} title="Remove">
        <Trash />
      </button>
    </span>
  );
}

/** A passage turned into words within a sentence, with its citation after it. */
function quoteInLine(editor: Editor, at: number, attrs: PassageAttrs): void {
  const { paperId, page, pageEnd, quote, noteId, noteKind, work } = attrs;
  editor
    .chain()
    .focus()
    .insertContentAt(
      { from: at, to: at + 1 },
      { type: "paragraph", content: [{ type: "text", text: `“${quote}” ` }, citationNode({ paperId, page, pageEnd, quote, noteId, noteKind, work })] },
    )
    .run();
}

function PassageView({ node, editor, getPos, selected, deleteNode }: NodeViewProps) {
  const attrs = node.attrs as PassageAttrs;
  const cited = useMemo(() => ({ ...attrs, sourceId: null, object: null, narrative: false, showPage: true }), [attrs]);
  return (
    <NodeViewWrapper className={`nbPassage ${attrs.color ? `mark-${attrs.color}` : ""} ${selected ? "selected" : ""}`}>
      <blockquote>
        {attrs.quote}{" "}
        <Cited cited={cited}>
          {(open) => (
            <>
              <OpenButton cited={cited} open={open} />
              <TrailButton getPos={getPos} />
            </>
          )}
        </Cited>
      </blockquote>
      <BlockTools onDelete={deleteNode} what="passage">
        <button
          type="button"
          className="textButton quiet"
          title="Make it part of a sentence that you can write around"
          onClick={() => {
            const at = getPos();
            if (at !== undefined) quoteInLine(editor, at, attrs);
          }}
        >
          Quote in a sentence
        </button>
      </BlockTools>
    </NodeViewWrapper>
  );
}

function FigureView({ node, selected, deleteNode }: NodeViewProps) {
  const attrs = node.attrs as FigureAttrs;
  const { paperId, page, cut, label, caption, width, height } = attrs;
  const [picture, setPicture] = useState<Crop | null | undefined>(undefined);
  const { onOpen } = useContext(NotebookContext);
  const box = useRef<HTMLButtonElement>(null);
  // Far down a long notebook, a figure is drawn when it is nearly in view.
  useEffect(() => {
    let stopped = false;
    const draw = () => {
      drawFigure({ paperId, page, cut }).then(
        (found) => !stopped && setPicture(found),
        () => !stopped && setPicture(null),
      );
    };
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        draw();
      },
      { rootMargin: "600px" },
    );
    observer.observe(element);
    return () => {
      stopped = true;
      observer.disconnect();
    };
  }, [paperId, page, cut]);
  const cited = useMemo(() => ({ paperId, page, sourceId: null, quote: null, work: attrs.work, object: null }), [paperId, page, attrs.work]);
  return (
    <NodeViewWrapper as="figure" className={`nbFigure ${selected ? "selected" : ""}`}>
      <button
        ref={box}
        type="button"
        className="nbPicture"
        style={width && height ? { aspectRatio: `${width} / ${height}`, width: Math.round(width * 1.35) } : undefined}
        title={`Open ${label || "it"} on page ${page}`}
        onClick={() => onOpen({ paperId, page, quote: null })}
      >
        {picture ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
          <img src={picture.src} alt={label || "Part of a page"} draggable={false} />
        ) : picture === null ? (
          <span className="hint">Its picture can’t be drawn now. Click to open page {page}.</span>
        ) : (
          <span className="galleryPlaceholder" aria-hidden />
        )}
      </button>
      <figcaption>
        {label && <strong>{label}</strong>} {caption && <span className="nbCaption">{withoutLabel(caption, label)} </span>}
        <CitationLink cited={cited} />
      </figcaption>
      <BlockTools onDelete={deleteNode} what="figure" />
    </NodeViewWrapper>
  );
}

export const CitationWithView = Citation.extend({ addNodeView: () => ReactNodeViewRenderer(CitationView, { as: "span" }) });
export const PassageWithView = PassageNode.extend({ addNodeView: () => ReactNodeViewRenderer(PassageView) });
export const FigureWithView = FigureNode.extend({ addNodeView: () => ReactNodeViewRenderer(FigureView) });
