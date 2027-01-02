"use client";

import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection } from "@tiptap/pm/state";
import type { Editor, NodeViewProps } from "@tiptap/react";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Crop } from "@/lib/crops";
import { authorsAndYear } from "@/lib/format";
import { NO_CITATIONS, signature, workFor, workKey, type CitedWork, type FormattedCitations, type Works } from "@/lib/notebook-citations";
import { drawFigure } from "@/lib/notebook-figures";
import { citationNode } from "@/lib/notebook-clips";
import { isWrapped, standOf, STANDS, WRAPPED_SIZE, wrappedSize, type Stand } from "@/lib/notebook-format";
import { LEAST_SIZE, notebookImage, sizeWithin } from "@/lib/notebook-images";
import {
  CaptionedTable,
  Citation,
  FigureNode,
  ImageNode,
  NotebookLink,
  PassageNode,
  plainCitation,
  type CitationAttrs,
  type FigureAttrs,
  type ImageAttrs,
  type NotebookLinkAttrs,
  type PassageAttrs,
} from "@/lib/notebook-schema";
import { resolveLink } from "@/lib/notebook-links";
import { peek, type Peek } from "@/lib/notebook-peek";
import { notebookPlaces, notebooks, readerNotes } from "@/lib/notebook-store";
import { goToUse } from "@/lib/notebook-trail";

import { CaptionedTableView } from "@/lib/notebook-table";

import { NO_CHECK, retractionText, type Retractions } from "@/lib/retractions";

import { withoutLabel } from "./gallery-panel";
import { ArrowRight, Grip, Trash, Warning, WrapIcon } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { Menu } from "./menu";

export interface Place {
  paperId: string;
  page: number | null;
  quote: string | null;
}

export interface NotebookView {
  cites: FormattedCitations;
  works: Works;
  /** Open a paper at a passage. */
  onOpen: (place: Place) => void;
  /** Show what stands behind the citation or passage at this place in the document. */
  onTrail?: (at: number) => void;
  /** Which works were retracted, and which could not be checked. */
  retractions?: Retractions;
  /** The notebook this is. */
  ownId?: string;
  /** Its figures, tables and equations have numbers. */
  numbered?: boolean;
  /** It is only shown, as an earlier version is: nothing in it can be changed. */
  readOnly?: boolean;
  /** Gets a picture of the writer's own, where that is not from the library. */
  pictureOf?: (imageId: string) => Promise<Blob>;
}
const NotebookContext = createContext<NotebookView>({ cites: NO_CITATIONS, works: new Map(), onOpen: () => undefined });
export const NotebookProvider = NotebookContext.Provider;

type AnyCited = Pick<CitationAttrs, "paperId" | "sourceId" | "page" | "quote" | "work"> & Partial<CitationAttrs>;

export function useCitation(cited: AnyCited): { html: string | null; text: string; work: CitedWork | null; open: (() => void) | null } {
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
export function CitationLink({ cited, className = "", pageOnly = false }: { cited: AnyCited; className?: string; /** What is beside it names the work. */ pageOnly?: boolean }) {
  const { html, text, open } = useCitation(cited);
  const retraction = useContext(NotebookContext).retractions?.get(workKey(cited));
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
  return (
    <>
      {pageOnly ? <span {...shared}>{cited.pageEnd && cited.pageEnd !== cited.page ? `pp.\u00a0${cited.page}–${cited.pageEnd}` : `p.\u00a0${cited.page}`}</span> : html ? <span {...shared} dangerouslySetInnerHTML={{ __html: html.replace(/\b(pp?\.) (?=\d)/g, "$1&nbsp;") }} /> : <span {...shared}>{text}</span>}
      {retraction?.retracted && (
        <span className="nbRetracted" role="img" aria-label="Retracted" title={retractionText(retraction)}>
          <Warning />
        </span>
      )}
    </>
  );
}

const CARD = 360;
/** A sentence is shown at about the size it has on a page at 120%. */
const PAGE_ZOOM = 1.15;

/** A citation that shows where it leads when the pointer rests on it. */
function Cited({ cited, always = false, pageOnly, children }: { cited: AnyCited; pageOnly?: boolean; /** Selected with the keyboard, which has no pointer. */ always?: boolean; children?: (open: (() => void) | null) => React.ReactNode }) {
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
        <CitationLink cited={cited} pageOnly={pageOnly} />
      </span>
      {(hovered || always) && (
        <Card anchor={anchor} cited={cited} onEnter={() => hover(true)} onLeave={() => hover(false)} onHide={hide}>
          {children?.(open) ?? <OpenButton cited={cited} open={open} />}
        </Card>
      )}
    </>
  );
}

export function OpenButton({ cited, open }: { cited: AnyCited; open: (() => void) | null }) {
  if (!open) return null;
  return (
    <button type="button" className="textButton" onClick={open}>
      {cited.paperId ? (cited.quote ? "Open this passage" : cited.page ? `Open page ${cited.page}` : "Open the paper") : "Open the source"} <ArrowRight />
    </button>
  );
}

/** Shows what stands behind a citation or a passage, beside the writing. */
function TrailButton({ getPos }: Pick<NodeViewProps, "getPos">) {
  const { onTrail, readOnly } = useContext(NotebookContext);
  if (!onTrail || readOnly) return null;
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

function CitationView({ node, editor, getPos, selected, decorations, updateAttributes, deleteNode }: NodeViewProps) {
  const cited = node.attrs as CitationAttrs;
  const { readOnly } = useContext(NotebookContext);
  const single = selected && editor.state.selection.to - editor.state.selection.from === 1;
  return (
    <NodeViewWrapper as="span" className={`nbCitation ${selected ? "selected" : ""}`} data-drag-handle="">
      <Cited cited={cited} always={single} pageOnly={decorations.some(({ spec }) => (spec as { pageOnly?: boolean }).pageOnly)}>
        {(open) => (
          <>
            <OpenButton cited={cited} open={open} />
            <TrailButton getPos={getPos} />
            {!readOnly && (
              <>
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

/** A card below the element it is about, or above it where there is more room. */
export function CardBox({ anchor, width, redrawn, children, ...rest }: { anchor: React.RefObject<HTMLElement | null>; width: number; /** Placed again when this changes. */ redrawn?: unknown } & React.HTMLAttributes<HTMLDivElement>) {
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<React.CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const box = anchor.current?.getBoundingClientRect();
    const height = card.current?.offsetHeight ?? 0;
    if (!box) return;
    const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
    const above = box.bottom + height + 14 > window.innerHeight && box.top > window.innerHeight - box.bottom;
    setPlace(above ? { left, bottom: window.innerHeight - box.top + 6 } : { left, top: box.bottom + 6 });
  }, [anchor, width, redrawn]);
  return createPortal(
    <div ref={card} className="nbCard" style={{ width, ...place }} {...rest}>
      {children}
    </div>,
    document.body,
  );
}

/** What a citation leads to: the paper, and the sentence on its page or the figure itself. */
export function Card({
  anchor,
  cited,
  onEnter,
  onLeave,
  onHide,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  cited: AnyCited;
  onEnter?: () => void;
  onLeave?: () => void;
  onHide: () => void;
  children: React.ReactNode;
}) {
  const { work } = useCitation(cited);
  const { retractions } = useContext(NotebookContext);
  const retraction = retractions && (retractions.get(workKey(cited)) ?? NO_CHECK);
  const picture = usePeek(cited);
  const notes = readerNotes.use();
  const note = cited.noteId ? notes?.find((each) => each.id === cited.noteId && each.text.trim()) : undefined;
  const width = Math.min(window.innerWidth - 16, picture ? Math.max(CARD, Math.min(600, Math.round(picture.width * PAGE_ZOOM) + 30)) : CARD);
  // A tall figure fits the window, whatever its shape.
  const shown = picture && Math.min(width - 30, (picture.width / picture.height) * Math.min(380, window.innerHeight * 0.45), picture.width * 2);
  const where = [cited.object, cited.page && `page ${cited.page}`].filter(Boolean).join(", ");
  return (
    <CardBox anchor={anchor} width={width} redrawn={picture} onMouseEnter={onEnter} onMouseLeave={onLeave} onMouseDown={(event) => event.preventDefault()}>
      <p className="nbCardTitle">{work ? <MathText text={work.title} /> : "This source is no longer in your library"}</p>
      {work && <p className="nbCardBy">{authorsAndYear(work.authors, work.year)}</p>}
      {retraction && (
        <p className={retraction.retracted ? "nbCardRetracted" : "nbCardBy"}>
          {retractionText(retraction)}{" "}
          {retraction.retracted && work?.doi && (
            <a href={`https://doi.org/${work.doi}`} target="_blank" rel="noopener noreferrer">
              Look for the notice
            </a>
          )}
        </p>
      )}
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
    </CardBox>
  );
}

export const useReadOnly = (): boolean => !!useContext(NotebookContext).readOnly;

export function BlockTools({ children, onDelete, what }: { children?: React.ReactNode; onDelete: () => void; what: string }) {
  if (useContext(NotebookContext).readOnly) return null;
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

/** A picture that can be made wider or narrower by its edge. `own` is how wide it is by itself. */
function Sized({ size: given, own, stand, onSize, children }: { size: number | null | undefined; own: number | null; stand: Stand | null; onSize: (size: number | null) => void; children: React.ReactNode }) {
  const { readOnly } = useContext(NotebookContext);
  const box = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const start = useRef({ x: 0, width: 0, full: 1 });
  const wrapped = isWrapped(stand);
  const size = wrapped ? wrappedSize(given) : given;
  const shown = dragged === null ? size : wrapped ? wrappedSize(dragged) : dragged;
  /** The width of the writing that it stands in. */
  const room = () => (wrapped ? box.current?.closest<HTMLElement>(".nbWriting") : box.current?.parentElement)?.clientWidth || 1;
  const now = () => {
    const width = box.current?.offsetWidth ?? 0;
    return sizeWithin((width / room()) * 100);
  };
  return (
    <div ref={box} className="nbSized" style={{ width: shown ? `${shown}${wrapped ? "cqw" : "%"}` : (own ?? undefined) }}>
      {children}
      {!readOnly && (
        <span
          className="nbSizer"
          contentEditable={false}
          role="slider"
          tabIndex={0}
          aria-label="Width of the picture"
          aria-valuemin={LEAST_SIZE}
          aria-valuemax={100}
          aria-valuenow={shown ?? 100}
          aria-valuetext={shown ? `${shown}% of the writing` : "Its own size"}
          title="Drag to resize. Double-click for its own size."
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            start.current = { x: event.clientX, width: box.current!.offsetWidth, full: room() };
            setDragged(now());
          }}
          onPointerMove={(event) => {
            if (dragged === null) return;
            // In the middle both edges move. At the right it is the left edge that is dragged.
            const { x, width, full } = start.current;
            setDragged(sizeWithin(((width + (stand === null ? 2 : stand === "right" || stand === "wrapRight" ? -1 : 1) * (event.clientX - x)) / full) * 100));
          }}
          onPointerUp={(event) => {
            if (dragged !== null && Math.abs(event.clientX - start.current.x) > 2) onSize(dragged);
            setDragged(null);
          }}
          onPointerCancel={() => setDragged(null)}
          onDoubleClick={() => onSize(null)}
          onKeyDown={(event) => {
            const by = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[event.key];
            if (!by) return;
            event.preventDefault();
            onSize(sizeWithin((size ?? now()) + by));
          }}
        />
      )}
    </div>
  );
}

/** Where a picture stands in the writing, as in other editors. */
function StandMenu({ stand, size, onStand }: { stand: Stand | null; size: number | null | undefined; onStand: (attrs: { stand: Stand | null; size?: number }) => void }) {
  return (
    <Menu
      label="Where it stands"
      title="Where it stands, and whether the text goes around it"
      buttonClassName="iconButton small"
      button={<WrapIcon />}
      align="end"
      items={STANDS.map(({ value, label }) => ({
        label,
        checked: value === stand,
        // Across the whole width there would be no room for words.
        onSelect: () => onStand({ stand: value, ...(isWrapped(value) && (!size || size > wrappedSize(size)) ? { size: WRAPPED_SIZE } : {}) }),
      }))}
    />
  );
}

/** A caption that is written in place, once `editing`. */
function Caption({ text, editing, onEdit, onChange }: { text: string; editing: boolean; onEdit: (editing: boolean) => void; onChange: (text: string) => void }) {
  const [draft, setDraft] = useState(text);
  if (useContext(NotebookContext).readOnly) return <span>{text}</span>;
  if (!editing)
    return (
      <span
        className="nbCaption"
        title="Edit the caption"
        onClick={() => onEdit(true)}
      >
        {text}
      </span>
    );
  return (
    <textarea
      className="nbCaptionField"
      aria-label="Caption"
      placeholder="Caption"
      rows={1}
      autoFocus
      value={draft}
      onFocus={(event) => event.target.setSelectionRange(draft.length, draft.length)}
      onChange={(event) => {
        const next = event.target.value.replace(/\s*\n\s*/g, " ");
        setDraft(next);
        onChange(next.trim());
      }}
      onBlur={() => onEdit(false)}
      onKeyDown={(event) => {
        if ((event.key !== "Enter" && event.key !== "Escape") || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onEdit(false);
      }}
    />
  );
}

function CaptionButton({ text, onEdit }: { text: string; onEdit: (editing: boolean) => void }) {
  return (
    <button type="button" className="textButton quiet" onClick={() => onEdit(true)}>
      {text ? "Edit the caption" : "Add a caption"}
    </button>
  );
}

/** Calls back once the element is nearly in view: far down a long notebook, a picture can wait. */
export function useNearView(box: React.RefObject<HTMLElement | null>, onNear: () => void): void {
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        onNear();
      },
      { rootMargin: "600px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, onNear]);
}

function ImageView({ node, editor, selected, deleteNode, updateAttributes }: NodeViewProps) {
  const change = byItself(editor, updateAttributes);
  const { imageId, alt, caption, width, height, size } = node.attrs as ImageAttrs;
  const stand = standOf(node.attrs.stand);
  const box = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [near, setNear] = useState(false);
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const { pictureOf = notebookImage } = useContext(NotebookContext);
  useNearView(box, useCallback(() => setNear(true), []));
  useEffect(() => {
    if (!near) return;
    let stopped = false;
    let url: string | null = null;
    pictureOf(imageId).then(
      (file) => {
        if (!stopped) setSrc((url = URL.createObjectURL(file)));
      },
      () => !stopped && setSrc(null),
    );
    return () => {
      stopped = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [near, imageId, pictureOf]);
  return (
    <NodeViewWrapper as="figure" className={`nbFigure nbOwn ${selected ? "selected" : ""}`}>
      <Sized size={size} own={width} stand={stand} onSize={(size) => change({ size })}>
        <div ref={box} className="nbPicture" style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}>
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local blob: URL, nothing to optimize
            <img src={src} alt={alt || caption || "Your picture"} draggable={false} />
          ) : src === null ? (
            <span className="hint">This picture can’t be shown now. Reload the page to try again.</span>
          ) : (
            <span className="galleryPlaceholder" aria-hidden />
          )}
        </div>
      </Sized>
      {(caption || editing) && (
        <figcaption>
          <Caption key={String(editing)} text={caption} editing={editing} onEdit={setEditing} onChange={(next) => updateAttributes({ caption: next })} />
        </figcaption>
      )}
      <BlockTools onDelete={deleteNode} what="picture">
        <CaptionButton text={caption} onEdit={setEditing} />
        <StandMenu stand={stand} size={size} onStand={change} />
      </BlockTools>
    </NodeViewWrapper>
  );
}

function FigureView({ node, editor, selected, deleteNode, updateAttributes }: NodeViewProps) {
  const change = byItself(editor, updateAttributes);
  const attrs = node.attrs as FigureAttrs;
  const { paperId, page, cut, label, caption, width, height } = attrs;
  const stand = standOf(attrs.stand);
  const [picture, setPicture] = useState<Crop | null | undefined>(undefined);
  const { onOpen } = useContext(NotebookContext);
  const box = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const words = withoutLabel(caption, label);
  const [near, setNear] = useState(false);
  useNearView(box, useCallback(() => setNear(true), []));
  // The same cut is a new object each time something else about the figure changes.
  const what = JSON.stringify({ paperId, page, cut });
  useEffect(() => {
    if (!near) return;
    let stopped = false;
    drawFigure(JSON.parse(what) as Pick<FigureAttrs, "paperId" | "page" | "cut">).then(
      (found) => !stopped && setPicture(found),
      () => !stopped && setPicture(null),
    );
    return () => {
      stopped = true;
    };
  }, [near, what]);
  const cited = useMemo(() => ({ paperId, page, sourceId: null, quote: null, work: attrs.work, object: null }), [paperId, page, attrs.work]);
  return (
    <NodeViewWrapper as="figure" className={`nbFigure ${selected ? "selected" : ""}`}>
      <Sized size={attrs.size} own={width && Math.round(width * 1.35)} stand={stand} onSize={(size) => change({ size })}>
        <button
          ref={box}
          type="button"
          className="nbPicture"
          style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}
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
      </Sized>
      <figcaption>
        {label && <strong>{label}</strong>}{" "}
        <Caption key={String(editing)} text={words} editing={editing} onEdit={setEditing} onChange={(next) => updateAttributes({ caption: next })} />{" "}
        <CitationLink cited={cited} />
      </figcaption>
      <BlockTools onDelete={deleteNode} what="figure">
        <CaptionButton text={words} onEdit={setEditing} />
        <StandMenu stand={stand} size={attrs.size} onStand={change} />
      </BlockTools>
    </NodeViewWrapper>
  );
}

/** A link to another notebook or a heading, by the name it has now. The side of the screen it is in follows it. */
function NotebookLinkView({ node, selected }: NodeViewProps) {
  const attrs = node.attrs as NotebookLinkAttrs;
  const { ownId } = useContext(NotebookContext);
  const { words, state, heading } = resolveLink(attrs, notebookPlaces.use(), notebooks.use());
  if (state !== "there") {
    return (
      <NodeViewWrapper as="span" className={`nbLink gone ${selected ? "selected" : ""}`} title={state === "trash" ? "It is in Deleted notebooks, in the ⋯ menu of your library, where you can recover it." : "It was deleted for good."}>
        {words} <small>(deleted)</small>
      </NodeViewWrapper>
    );
  }
  const missing = attrs.heading !== null && !heading;
  return (
    <NodeViewWrapper as="span" className={`nbLink ${selected ? "selected" : ""}`}>
      <a
        href={`/notebooks/${attrs.notebookId}`}
        draggable={false}
        tabIndex={-1}
        title={missing ? "That heading is no longer there. Opens the notebook." : undefined}
        onClick={(event) => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if (attrs.heading !== null && !missing) goToUse({ notebookId: attrs.notebookId, link: attrs });
          if (attrs.notebookId === ownId) event.preventDefault();
        }}
      >
        {words}
      </a>
    </NodeViewWrapper>
  );
}

export const NotebookLinkWithView = NotebookLink.extend({
  addNodeView: () => ReactNodeViewRenderer(NotebookLinkView, { as: "span" }),
  addKeyboardShortcuts() {
    return {
      // Selected with the arrow keys, it opens.
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection) || selection.node.type !== this.type) return false;
        const element = editor.view.nodeDOM(selection.from);
        if (element instanceof HTMLElement) element.querySelector("a")?.click();
        return true;
      },
    };
  },
});
export const CitationWithView = Citation.extend({ addNodeView: () => ReactNodeViewRenderer(CitationView, { as: "span" }) });
export const PassageWithView = PassageNode.extend({ addNodeView: () => ReactNodeViewRenderer(PassageView) });
/** Changes a picture by one step of undo, however soon after the change before. */
const byItself = (editor: Editor, updateAttributes: NodeViewProps["updateAttributes"]) => (attrs: Record<string, unknown>) => {
  editor.view.dispatch(closeHistory(editor.state.tr));
  updateAttributes(attrs);
};

/** On the outermost element, which is the one that the writing goes around. */
const STANDING = { attrs: ({ node }: { node: { attrs: Record<string, unknown> } }) => ({ "data-stand": standOf(node.attrs.stand) ?? "" }) };
export const FigureWithView = FigureNode.extend({ addNodeView: () => ReactNodeViewRenderer(FigureView, STANDING) });
export const ImageWithView = ImageNode.extend({ addNodeView: () => ReactNodeViewRenderer(ImageView, STANDING) });
export const TableWithCaption = CaptionedTable.extend({
  addNodeView:
    () =>
    ({ node, view, getPos }) =>
      new CaptionedTableView(node, view, getPos),
});
