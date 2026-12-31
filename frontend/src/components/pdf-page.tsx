"use client";

import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { findQuote, findQuotePart } from "@/lib/anchors";
import type { Highlight, KnownReference, MarginNote, Rect, SharedNote } from "@/lib/api";
import { takeFirstPage } from "@/lib/first-page";
import { afterPagesInView, drawFirst, drawOn } from "@/lib/draw-order";
import { dropDraft, highlightDraft, keepDraft, keepNewNote, marginDraft, newMarginDraft, readDraft, readNewNote } from "@/lib/drafts";
import { textInside, toPageRects, type Box, type TextBox } from "@/lib/geometry";
import type { PaperObject } from "@/lib/objects";
import type { PageSize } from "@/lib/pdf";
import { loadPdfJs } from "@/lib/pdf";
import { knownNote, markOf } from "@/lib/cited-passage";
import type { LinkTarget, PageLink } from "@/lib/references";
import { blockAt, inkBlocks, inkGrid } from "@/lib/regions";
import type { Block } from "@/lib/structure";
import { personColor } from "@/lib/teams";
import { enhanceTextLayer } from "@/lib/text-selection";
import { canvasRatio } from "@/lib/zoom";

import { MarginIcon, Plus } from "./icons";
import { Markdown } from "./markdown";
import { NoteEditor } from "./note-editor";
import { NoteToolbar, TagEditor } from "./note-tags";
import { PersonName, TeamNotesLinks } from "./team-notes";

export type Mode = "select" | "snip";

interface PageActions {
  /** `box` is where the snip is, in the PDF's own units. */
  onSnip: (page: number, imagePng: string, text: string, box: Box, label?: string) => void;
  onHighlightNote: (highlight: Highlight, note: string) => void;
  onHighlightDelete: (highlight: Highlight) => void;
  onNoteCreate: (page: number, y: number, text: string, tags: string[]) => Promise<void>;
  onNoteUpdate: (note: MarginNote, text: string) => void;
  onNoteDelete: (note: MarginNote) => void;
}

interface PdfPageProps extends PageActions {
  doc: PDFDocumentProxy;
  paperId: string;
  pageNumber: number;
  size: PageSize;
  scale: number;
  mode: Mode;
  highlights: Highlight[];
  notes: MarginNote[];
  /** What teammates shared on this page: highlights and margin notes. */
  teamNotes: SharedNote[];
  onTeamNote: (note: SharedNote) => void;
  /** This page's text blocks, once read; used to find a whole display equation from a click. */
  blocks?: Block[];
  showMargin: boolean;
  pulse: boolean;
  /** A sentence to find, flash and scroll to (from a citation). It may run on to `pageEnd`. */
  flash?: { page: number; pageEnd?: number | null; quote?: string; box?: Rect; key: number } | null;
  /** What can be clicked on this page: citations, links inside the paper, web links. */
  links?: PageLink[];
  /** Where a link goes, and the reference entry it points at when it is a citation. */
  linkTarget?: (link: PageLink) => Promise<LinkTarget | null>;
  onFollow?: (link: PageLink) => void;
  /** What the reader's library knows of the works cited. */
  known?: Map<PageLink, KnownReference>;
  /** Show what the cited paper says itself. */
  onCheckCitation?: (link: PageLink) => void;
  /** The pointer rests on words that name a figure, table or equation; null once it leaves them. */
  onObject?: (object: PaperObject | null, words?: DOMRect) => void;
  /** Something on this page to outline, as fractions of the page. */
  outlined?: Rect | null;
  /** A highlight to open with its note editor, e.g. right after "Highlight + note". */
  openHighlightId: string | null;
  /** The paper opens at this page. */
  opensHere?: boolean;
  onOpenHandled: () => void;
}

/** Start rendering a page when it is this close (in px) to the visible part of the paper. */
const RENDER_MARGIN = 1200;
/** Free a rendered page once it is this far away. Larger than RENDER_MARGIN, so a page at the
 * edge is not rendered and freed over and over as the reader scrolls back and forth. */
const RELEASE_MARGIN = 3600;

function isInView(page: HTMLElement | null): boolean {
  const box = page?.getBoundingClientRect();
  return !!box && box.bottom > 0 && box.top < window.innerHeight;
}

export function PdfPage(props: PdfPageProps) {
  const { doc, pageNumber, size, scale, mode, highlights, notes, pulse } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!!props.opensHere);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [overTeam, setOverTeam] = useState<string | null>(null);
  const [snip, setSnip] = useState<{ start: [number, number]; end: [number, number] } | null>(null);
  const [flash, setFlash] = useState<Box | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped each time the text layer finishes rendering, so quote-only highlights get placed.
  const [textVersion, setTextVersion] = useState(0);
  const [derived, setDerived] = useState<Record<string, Rect[]>>({});
  const [overLink, setOverLink] = useState<PageLink | null>(null);
  const [preview, setPreview] = useState<{ link: PageLink; target: LinkTarget } | null>(null);
  const linkTarget = props.linkTarget;
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The note under a citation can be clicked, so it stays while the pointer is on its way there. */
  function pointAt(link: PageLink | null) {
    if (link === null && overLink && preview?.link === overLink && preview.target.text) {
      leaveTimer.current ??= setTimeout(() => {
        leaveTimer.current = null;
        setOverLink(null);
      }, 250);
      return;
    }
    keepLink();
    if (link !== overLink) setOverLink(link);
  }
  function keepLink() {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  }
  useEffect(() => () => void (leaveTimer.current && clearTimeout(leaveTimer.current)), []);
  const onObject = useRef(props.onObject);
  useEffect(() => {
    onObject.current = props.onObject;
  });
  useEffect(() => {
    if (!overLink || !linkTarget || overLink.url) return;
    let cancelled = false;
    let named = false;
    // A short wait, so the preview does not flicker up while the pointer only passes over.
    const timer = setTimeout(() => {
      void linkTarget(overLink).then((target) => {
        if (cancelled || !target) return;
        const page = surface.current?.getBoundingClientRect();
        if (target.object && page && onObject.current) {
          const { x, y, w, h } = overLink.rect;
          named = true;
          onObject.current(target.object, new DOMRect(page.left + x * page.width, page.top + y * page.height, w * page.width, h * page.height));
        } else setPreview({ link: overLink, target });
      });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (named) onObject.current?.(null);
    };
  }, [overLink, linkTarget]);

  const width = size.width * scale;
  const height = size.height * scale;

  useEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    // The pages scroll inside their own container, so it must be the root for the margins to apply.
    const root = element.closest(".pages");
    // Render a page as it comes near, and free it again once it is far away, so only the pages
    // around the reader hold a canvas and a text layer. Keeping every page a reader has passed
    // costs hundreds of MB of canvas and makes a zoom re-render the whole paper.
    const near = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { root, rootMargin: `${RENDER_MARGIN}px 0px` },
    );
    const far = new IntersectionObserver(
      ([entry]) => {
        // Keep a page that holds part of the reader's selection, so a long drag still works.
        if (!entry.isIntersecting && !window.getSelection()?.containsNode(element, true)) {
          setVisible(false);
        }
      },
      { root, rootMargin: `${RELEASE_MARGIN}px 0px` },
    );
    near.observe(element);
    far.observe(element);
    return () => {
      near.disconnect();
      far.disconnect();
    };
  }, []);

  // The page a paper opens at is drawn at once, without waiting to be scrolled to.
  const [opensHere] = useState(props.opensHere);
  const opening = useRef(true);
  useEffect(() => {
    if (!visible) {
      // Far from view: give the canvas memory back and drop the text layer's DOM.
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
      textLayerRef.current?.replaceChildren();
      return;
    }
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let spare: HTMLCanvasElement | null = null;
    // Browsers are slow to give a canvas's memory back by themselves.
    const freeSpare = () => {
      if (spare) spare.width = spare.height = 0;
      spare = null;
    };
    let textLayer: { cancel: () => void } | null = null;
    let releaseLayer: (() => void) | null = null;
    const inView = isInView(wrapper.current) || (!!opensHere && opening.current);
    opening.current = false;
    const drawn = inView ? drawFirst() : () => {};
    void (async () => {
      if (!inView) await afterPagesInView();
      if (cancelled) return;
      const pdfjs = await loadPdfJs();
      const page = await doc.getPage(pageNumber);
      if (cancelled || !canvasRef.current || !textLayerRef.current) return;
      const viewport = page.getViewport({ scale });
      const ratio = canvasRatio(viewport.width, viewport.height, window.devicePixelRatio || 1);
      const shownCanvas = canvasRef.current;
      // After a zoom the page as it was, stretched, stays up until the sharp one is ready.
      const canvas = shownCanvas.width ? document.createElement("canvas") : shownCanvas;
      if (canvas !== shownCanvas) spare = canvas;
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      const first = await takeFirstPage(doc, pageNumber, scale);
      if (cancelled) return;
      if (first) {
        canvas.getContext("2d", { alpha: false })?.drawImage(first.picture, 0, 0);
        first.picture.width = 0; // gives its memory back at once
      } else {
        renderTask = page.render({
          canvas,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        });
        renderTask.onContinue = drawOn;
        try {
          await renderTask.promise;
        } catch {
          return; // cancelled by a newer render
        }
        if (cancelled) return;
      }
      if (canvas !== shownCanvas) {
        shownCanvas.width = canvas.width;
        shownCanvas.height = canvas.height;
        shownCanvas.getContext("2d")?.drawImage(canvas, 0, 0);
        freeSpare();
      }
      // The reader may have left the page while its text was fetched.
      const container = textLayerRef.current;
      if (cancelled || !container) return;
      container.replaceChildren();
      const layer = new pdfjs.TextLayer({
        textContentSource: (await first?.text.catch(() => null)) ?? page.streamTextContent(),
        container,
        viewport,
      });
      textLayer = layer;
      try {
        await layer.render();
      } catch {
        return; // cancelled
      }
      if (cancelled) return;
      releaseLayer = enhanceTextLayer(container);
      setTextVersion((version) => version + 1);
      // Once it is on screen: what waits for it would hold that up.
    })().finally(() => requestAnimationFrame(() => setTimeout(drawn, 0)));
    return () => {
      cancelled = true;
      drawn();
      renderTask?.cancel();
      freeSpare();
      textLayer?.cancel();
      releaseLayer?.();
    };
  }, [doc, pageNumber, scale, visible, opensHere]);

  // Highlights made in the text view only carry their quote: find it in the text layer.
  const quoteOnly = highlights.filter((h) => !h.rects.length);
  const quoteKey = quoteOnly.map((h) => h.id).join(",");
  useEffect(() => {
    const layer = textLayerRef.current;
    const page = surface.current?.getBoundingClientRect();
    if (!textVersion || !layer || !page || !quoteOnly.length) return;
    const next: Record<string, Rect[]> = {};
    for (const h of quoteOnly) next[h.id] = quoteRects(layer, page, h.quote);
    setDerived(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textVersion, quoteKey]);
  // Flash a cited sentence once the text layer is there to find it in; fall back to the page.
  const [flashRects, setFlashRects] = useState<Rect[]>([]);
  const flashKey = props.flash?.key;
  // Each flash runs once. The text layer is rebuilt whenever the page comes back into view, and
  // re-running an old flash then would pull the reader back to a citation they already left.
  const flashed = useRef<number | null>(null);
  // Kept over re-renders: the page's text arriving mid-flash must not leave the flash on for good.
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (flashTimer.current && clearTimeout(flashTimer.current)), []);
  useEffect(() => {
    const layer = textLayerRef.current;
    const page = surface.current?.getBoundingClientRect();
    if (!props.flash || !page || flashed.current === props.flash.key) return;
    // A place on the page is known at once; a sentence has to wait for the page's text.
    if (!props.flash.box && (!textVersion || !layer || !props.flash.quote)) return;
    flashed.current = props.flash.key;
    const rects = props.flash.box ? [props.flash.box] : quoteRects(layer!, page, props.flash.quote!, flashPart(props.flash, pageNumber));
    setFlashRects(rects);
    const root = wrapper.current?.closest(".pages");
    // Following a link has already scrolled to its box; a second scroll could only move it away.
    if (rects.length && root && !props.flash.box && pageNumber === props.flash.page) {
      // Where the sentence is now, in the scroll container's coordinates; this replaces the
      // scroll to the top of the page that may still be under way.
      const sentenceTop = page.top + rects[0].y * height;
      const target = root.scrollTop + sentenceTop - root.getBoundingClientRect().top - 140;
      root.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    }
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashRects([]), 2600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flashKey, textVersion]);
  const shown = highlights
    .map((h) => (h.rects.length ? h : { ...h, rects: derived[h.id] ?? [] }))
    .filter((h) => h.rects.length);

  /** The equation, figure or table under a point, found from the ink on the rendered page. */
  function visualBlockAt(x: number, y: number): Box | null {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !context || !canvas.width) return null;
    const ratio = canvas.width / width;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const grid = inkGrid(pixels, canvas.width, canvas.height, Math.max(1, Math.round(3 * ratio)), 1 / ratio);
    const blocks = inkBlocks(grid, 2, 2);
    let found = blockAt(blocks, x, y, 14);
    // A display equation is spread out (sums, fractions, its number): take the whole equation
    // block from the text structure and every piece of ink inside it.
    const equation = props.blocks
      ?.filter((b) => b.kind === "equation")
      .map((b) => ({
        left: b.box.left * scale - 4,
        right: b.box.right * scale + 4,
        top: b.box.top * scale - 4,
        bottom: b.box.bottom * scale + 4,
      }))
      .find((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
    if (equation) {
      found = blocks
        .filter((b) => b.left < equation.right && b.right > equation.left && b.top < equation.bottom && b.bottom > equation.top)
        .reduce(
          (all, b) => ({
            left: Math.min(all.left, b.left),
            right: Math.max(all.right, b.right),
            top: Math.min(all.top, b.top),
            bottom: Math.max(all.bottom, b.bottom),
          }),
          equation,
        );
    }
    if (!found || found.right - found.left < 8 || found.bottom - found.top < 6) return null;
    const pad = 6;
    return {
      left: Math.max(0, found.left - pad),
      top: Math.max(0, found.top - pad),
      right: Math.min(width, found.right + pad),
      bottom: Math.min(height, found.bottom + pad),
    };
  }

  function textBoxes(): TextBox[] {
    const layer = textLayerRef.current;
    const page = surface.current?.getBoundingClientRect();
    if (!layer || !page) return [];
    return Array.from(layer.querySelectorAll<HTMLElement>("span"))
      .filter((span) => span.childElementCount === 0 && span.textContent?.trim())
      .map((span) => {
        const rect = span.getBoundingClientRect();
        return {
          text: span.textContent ?? "",
          left: rect.left - page.left,
          right: rect.right - page.left,
          top: rect.top - page.top,
          bottom: rect.bottom - page.top,
        };
      });
  }

  function localPoint(event: React.MouseEvent): [number, number] {
    const rect = surface.current!.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  /** A box was drawn, or one point clicked, on the page. */
  function finishSnip(start: [number, number], end: [number, number]) {
    if (!canvasRef.current) return;
    let box: Box | null = normalize(start, end);
    let label: string | undefined;
    if (box.right - box.left < 12 || box.bottom - box.top < 12) {
      // A click rather than a drag: take the whole equation, figure or table under it.
      box = visualBlockAt(end[0], end[1]);
      if (box) label = box.bottom - box.top > 70 ? "Figure or table" : "Equation";
    }
    const png = box && cropCanvas(canvasRef.current, box, width);
    if (!box || !png) return;
    setFlash(box);
    setTimeout(() => setFlash(null), 1200);
    const unit = size.width / width;
    const place = { left: box.left * unit, top: box.top * unit, right: box.right * unit, bottom: box.bottom * unit };
    props.onSnip(pageNumber, png, textInside(textBoxes(), box), place, label);
  }

  // The drag is followed over the whole window, as it may end beside the page it began on.
  const snipStart = snip?.start;
  const finish = useRef(finishSnip);
  useEffect(() => {
    finish.current = finishSnip;
  });
  useEffect(() => {
    if (!snipStart) return;
    const pointOnPage = (event: MouseEvent): [number, number] => {
      const page = surface.current!.getBoundingClientRect();
      const within = (value: number, most: number) => Math.min(most, Math.max(0, value));
      return [within(event.clientX - page.left, page.width), within(event.clientY - page.top, page.height)];
    };
    const onMove = (event: MouseEvent) => setSnip({ start: snipStart, end: pointOnPage(event) });
    const onUp = (event: MouseEvent) => {
      setSnip(null);
      finish.current(snipStart, pointOnPage(event));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [snipStart]);

  function highlightAt(x: number, y: number): Highlight | undefined {
    const fx = x / width;
    const fy = y / height;
    return shown.find((h) =>
      h.rects.some((r) => fx >= r.x && fx <= r.x + r.w && fy >= r.y - 0.002 && fy <= r.y + r.h + 0.002),
    );
  }

  function teamNoteAt(x: number, y: number): SharedNote | undefined {
    const fx = x / width;
    const fy = y / height;
    return props.teamNotes.find((note) => note.rects.some((r) => fx >= r.x && fx <= r.x + r.w && fy >= r.y && fy <= r.y + r.h + 0.004));
  }

  const links = mode === "select" ? (props.links ?? []) : [];
  function linkAt(x: number, y: number): PageLink | undefined {
    const fx = x / width;
    const fy = y / height;
    return links.find((l) => fx >= l.rect.x && fx <= l.rect.x + l.rect.w && fy >= l.rect.y && fy <= l.rect.y + l.rect.h);
  }
  const activeLink = overLink && links.includes(overLink) ? overLink : null;

  function showTip(id: string | null) {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    // Time enough to get from the words to the buttons under them, also over another highlight.
    if (id && (!hovered || id === hovered)) setHovered(id);
    else hideTimer.current = setTimeout(() => setHovered(id), 300);
  }

  const requested = shown.some((h) => h.id === props.openHighlightId) ? props.openHighlightId : null;
  const pinnedId = pinned ?? requested;
  const tipId = pinnedId ?? hovered;
  const tip = shown.find((h) => h.id === tipId);
  const teamTip = tipId ? undefined : props.teamNotes.find((note) => note.id === overTeam);
  const releaseRequest = () => {
    if (requested) props.onOpenHandled();
  };

  return (
    <div className="pageRow" ref={wrapper} data-page={pageNumber}>
      <div
        ref={surface}
        className={`pdfPage mode-${mode} ${pulse ? "pulse" : ""} ${activeLink ? "overLink" : ""}`}
        style={
          {
            // From the live zoom, so a pinch stretches the page before `scale` follows (use-zoom.ts).
            width: atZoom(size.width),
            height: atZoom(size.height),
            "--total-scale-factor": "var(--zoom)",
            "--scale-round-x": "1px",
            "--scale-round-y": "1px",
          } as React.CSSProperties
        }
        onMouseMove={(event) => {
          if (mode !== "select") return;
          const [x, y] = localPoint(event);
          // Not while text is being selected: the note would cover the words the drag is on its way to.
          const hit = event.buttons === 0 ? highlightAt(x, y) : undefined;
          if (hit) showTip(hit.id);
          else if (hovered) showTip(null);
          const theirs = hit || event.buttons !== 0 ? null : (teamNoteAt(x, y)?.id ?? null);
          if (theirs !== overTeam) setOverTeam(theirs);
          // Not while a selection is being dragged across a citation.
          const link = event.buttons === 0 ? (linkAt(x, y) ?? null) : null;
          pointAt(link);
        }}
        onMouseLeave={() => {
          showTip(null);
          setOverTeam(null);
          pointAt(null);
        }}
        onMouseDown={(event) => {
          if (mode === "snip" && event.button === 0) {
            event.preventDefault();
            const point = localPoint(event);
            setSnip({ start: point, end: point });
          } else if (hovered) setHovered(null);
        }}
        onClick={(event) => {
          const [x, y] = localPoint(event);
          if (mode === "select" && window.getSelection()?.isCollapsed) {
            const hit = highlightAt(x, y);
            setPinned(hit ? hit.id : null);
            const theirs = hit ? undefined : teamNoteAt(x, y);
            if (theirs) props.onTeamNote(theirs);
            const link = hit || theirs ? undefined : linkAt(x, y);
            if (link) {
              setOverLink(null);
              props.onFollow?.(link);
            }
          }
        }}
      >
        <canvas ref={canvasRef} aria-hidden />
        <div className="highlightLayer" aria-hidden>
          {shown.map((h) =>
            h.rects.map((r, index) => (
              <div
                key={`${h.id}-${index}`}
                className={`hl hl-${h.color} ${h.note ? "hasNote" : ""} ${tipId === h.id ? "active" : ""}`}
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
              />
            )),
          )}
        </div>
        {props.teamNotes.length > 0 && (
          <div className="highlightLayer" aria-hidden>
            {props.teamNotes.map((note) =>
              note.rects.map((r, index) => (
                <div
                  key={`${note.id}-${index}`}
                  className={`teamMark ${overTeam === note.id ? "active" : ""}`}
                  style={
                    {
                      "--person": personColor(note.user_id),
                      left: `${r.x * 100}%`,
                      top: `${r.y * 100}%`,
                      width: `${r.w * 100}%`,
                      height: `${r.h * 100}%`,
                    } as React.CSSProperties
                  }
                />
              )),
            )}
          </div>
        )}
        {props.flash && flashRects.length > 0 && (
          <div className="highlightLayer" aria-hidden>
            {flashRects.map((r, index) => (
              <div
                key={`${flashKey}-${index}`}
                className="citeFlash"
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
              />
            ))}
          </div>
        )}
        {props.outlined && (
          <div className="highlightLayer" aria-hidden>
            <div
              className="objectOutline"
              style={{
                left: `${props.outlined.x * 100}%`,
                top: `${props.outlined.y * 100}%`,
                width: `${props.outlined.w * 100}%`,
                height: `${props.outlined.h * 100}%`,
              }}
            />
          </div>
        )}
        {!!props.known?.size && (
          <div className="highlightLayer" aria-hidden>
            {links.map((link, index) => {
              const mark = markOf(props.known?.get(link));
              const { x, y, w, h } = link.rect;
              return (
                mark && (
                  <div
                    key={index}
                    className={`citeMark ${mark}`}
                    style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
                  />
                )
              );
            })}
          </div>
        )}
        {activeLink && (
          <div className="highlightLayer" aria-hidden>
            <div
              className="linkHover"
              style={{
                left: `${activeLink.rect.x * 100}%`,
                top: `${activeLink.rect.y * 100}%`,
                width: `${activeLink.rect.w * 100}%`,
                height: `${activeLink.rect.h * 100}%`,
              }}
            />
          </div>
        )}
        <div ref={textLayerRef} className="textLayer" />
        {activeLink && (activeLink.url || preview?.link === activeLink) && (
          <LinkTip
            link={activeLink}
            target={preview?.link === activeLink ? preview.target : null}
            known={props.known?.get(activeLink)}
            pageNumber={pageNumber}
            width={width}
            height={height}
            onEnter={keepLink}
            onLeave={() => pointAt(null)}
            onCheck={
              props.onCheckCitation &&
              (() => {
                keepLink();
                setOverLink(null);
                props.onCheckCitation?.(activeLink);
              })
            }
          />
        )}
        {teamTip && (
          <div
            className="highlightTip teamTip"
            role="tooltip"
            style={{
              top: (teamTip.rects[teamTip.rects.length - 1].y + teamTip.rects[teamTip.rects.length - 1].h) * height + 6,
              left: Math.max(0, Math.min(teamTip.rects[0].x * width, width - 300)),
            }}
          >
            <PersonName userId={teamTip.user_id} name={teamTip.name} />
            {teamTip.text.trim() && <Markdown text={teamTip.text} />}
            <p className="hint">{teamTip.replies.length ? `${replyCount(teamTip)}. Click to read or reply.` : "Click to reply."}</p>
          </div>
        )}
        {snip && <div className="snipBox" style={boxStyle(normalize(snip.start, snip.end))} />}
        {flash && <div className="flashBox" style={boxStyle(flash)} />}
        {tip && (
          <HighlightTip
            key={tip.id}
            highlight={tip}
            top={(tip.rects[tip.rects.length - 1].y + tip.rects[tip.rects.length - 1].h) * height + 6}
            left={Math.min(tip.rects[0].x * width, width - 300)}
            pinned={pinnedId === tip.id}
            onEnter={() => showTip(tip.id)}
            onLeave={() => showTip(null)}
            onPin={() => setPinned(tip.id)}
            onCancelEdit={releaseRequest}
            onClose={() => {
              setPinned(null);
              setHovered(null);
              releaseRequest();
            }}
            onSave={(note) => props.onHighlightNote(tip, note)}
            onDelete={() => {
              setPinned(null);
              releaseRequest();
              props.onHighlightDelete(tip);
            }}
          />
        )}
        <span className="pageNumber" aria-hidden>
          {pageNumber}
        </span>
      </div>
      {props.showMargin && (
        <MarginColumn
          paperId={props.paperId}
          pageNumber={pageNumber}
          height={height}
          cssHeight={atZoom(size.height)}
          notes={notes}
          teamNotes={props.teamNotes.filter((note) => note.y !== null)}
          onTeamNote={props.onTeamNote}
          onCreate={props.onNoteCreate}
          onUpdate={props.onNoteUpdate}
          onDelete={props.onNoteDelete}
        />
      )}
    </div>
  );
}

const replyCount = ({ replies }: SharedNote) => `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`;

/** What a link leads to, shown under it while the pointer rests there. */
function LinkTip({
  link,
  target,
  known,
  pageNumber,
  width,
  height,
  onEnter,
  onLeave,
  onCheck,
}: {
  link: PageLink;
  target: LinkTarget | null;
  known?: KnownReference;
  pageNumber: number;
  width: number;
  height: number;
  onEnter: () => void;
  onLeave: () => void;
  onCheck?: () => void;
}) {
  const tipWidth = Math.min(420, width - 16);
  const left = Math.max(8, Math.min(link.rect.x * width - 12, width - tipWidth - 8));
  // Under the link, or over it when the link is near the foot of the page.
  const below = link.rect.y < 0.8;
  const position = below
    ? { top: (link.rect.y + link.rect.h) * height + 6 }
    : { bottom: (1 - link.rect.y) * height + 6 };
  let body: string;
  if (link.url) body = link.url.replace(/^mailto:/, "");
  else if (target?.text) body = target.text;
  else if (target) body = target.page === pageNumber ? "Elsewhere on this page" : `Page ${target.page}`;
  else return null;
  // The page underneath would take a pointer on the note for one on its own text.
  const keepIn = (event: React.MouseEvent) => event.stopPropagation();
  if (target?.text) {
    return (
      <div
        className="linkTip reference"
        style={{ left, maxWidth: tipWidth, ...position }}
        role="tooltip"
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onMouseMove={keepIn}
        onMouseDown={keepIn}
        onMouseUp={keepIn}
        onClick={keepIn}
      >
        <p className="linkTipBody">{body}</p>
        {known && <p className="linkTipKnown">{knownNote(known)}</p>}
        {known?.saved_note && <p className="linkTipKnown">Why you saved it: {known.saved_note}</p>}
        {!!known?.team_notes.length && (
          <p className="linkTipKnown">
            <TeamNotesLinks on={known.team_notes} />
          </p>
        )}
        {onCheck && (
          <button type="button" className="textButton" onClick={onCheck}>
            {known && !known.paper_id ? "Find the cited paper" : "See the cited passage"}
          </button>
        )}
        <p className="linkTipHint">Click the citation to go to the reference list, page {target.page}</p>
      </div>
    );
  }
  return (
    <div className="linkTip" style={{ left, maxWidth: tipWidth, ...position }} role="tooltip">
      <p className="linkTipBody">{body}</p>
      <p className="linkTipHint">
        {link.url ? "Click to open in a new tab" : "Click to go there"}
      </p>
    </div>
  );
}

function HighlightTip({
  highlight,
  top,
  left,
  pinned,
  onEnter,
  onLeave,
  onPin,
  onCancelEdit,
  onClose,
  onSave,
  onDelete,
}: {
  highlight: Highlight;
  top: number;
  left: number;
  pinned: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onPin: () => void;
  onCancelEdit: () => void;
  onClose: () => void;
  onSave: (note: string) => void;
  onDelete: () => void;
}) {
  const draftKey = highlightDraft(highlight.id);
  // Text typed here earlier and never saved: open the editor on it again.
  const [unsaved] = useState(() => readDraft(draftKey));
  const [editing, setEditing] = useState(unsaved !== null || (pinned && !highlight.note));
  const [draft, setDraft] = useState(unsaved ?? highlight.note);
  // Once saved, the note goes back to showing only on hover.
  const save = () => {
    onSave(draft);
    setEditing(false);
    onClose();
  };
  const cancel = () => {
    dropDraft(draftKey);
    setDraft(highlight.note);
    setEditing(false);
    onCancelEdit();
  };
  return (
    <div
      className="highlightTip"
      style={{ top, left: Math.max(0, left) }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      // The page underneath would take the pointer here for one that has left the highlight.
      onMouseMove={(event) => event.stopPropagation()}
      // Once the reader is typing, the note stays open wherever the pointer goes.
      onFocus={() => editing && onPin()}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}
      role="dialog"
      aria-label="Highlight note"
    >
      {editing ? (
        <>
          <NoteEditor
            label="Note on this highlight"
            value={draft}
            onChange={(text) => {
              setDraft(text);
              keepDraft(draftKey, text, highlight.note);
            }}
            autoFocus={unsaved === null}
            onSubmit={save}
            onCancel={cancel}
          />
          {unsaved !== null && draft === unsaved && <p className="hint">You typed this earlier but didn’t save it.</p>}
          <div className="tipActions">
            <button className="button small primary" onClick={save}>
              Save note
            </button>
            <button className="button small" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          {highlight.note ? (
            <Markdown text={highlight.note} />
          ) : (
            <p className="hint">No note on this highlight yet.</p>
          )}
          <div className="tipActions">
            <button
              className="textButton"
              onClick={() => {
                onPin();
                setEditing(true);
              }}
            >
              {highlight.note ? "Edit note" : "Add note"}
            </button>
            <button className="textButton danger" onClick={onDelete}>
              Remove highlight
            </button>
            {pinned && (
              <button className="textButton" onClick={onClose}>
                Close
              </button>
            )}
          </div>
        </>
      )}
      <NoteToolbar id={highlight.id} kind="highlight" tags={highlight.tags} />
    </div>
  );
}

/** A length on the page, given in the PDF's own units, at the zoom of the moment. */
const atZoom = (length: number) => `calc(var(--zoom) * ${length}px)`;

function NoteLabel({ text = "Margin note" }: { text?: string }) {
  return (
    <p className="marginNoteLabel">
      <MarginIcon />
      {text}
    </p>
  );
}

function MarginColumn({
  paperId,
  pageNumber,
  height,
  cssHeight,
  notes,
  teamNotes,
  onTeamNote,
  onCreate,
  onUpdate,
  onDelete,
}: {
  paperId: string;
  pageNumber: number;
  height: number;
  /** The same as CSS, which follows a pinch as it happens. */
  cssHeight: string;
  notes: MarginNote[];
  /** Teammates' margin notes, to read. */
  teamNotes: SharedNote[];
  onTeamNote: (note: SharedNote) => void;
  onCreate: (page: number, y: number, text: string, tags: string[]) => Promise<void>;
  onUpdate: (note: MarginNote, text: string) => void;
  onDelete: (note: MarginNote) => void;
}) {
  const newKey = newMarginDraft(paperId, pageNumber);
  // A note typed here before a reload and never saved comes back open.
  const [draft, setDraftState] = useState(() => readNewNote(newKey));
  const [restored, setRestored] = useState(draft !== null);
  const [tags, setTags] = useState<string[]>([]);
  const saving = useRef(false);
  const setDraft = (next: { y: number; text: string } | null) => {
    if (next) keepNewNote(newKey, next);
    else {
      dropDraft(newKey);
      setRestored(false);
    }
    setDraftState(next);
  };
  /** Once, however often Save is pressed. A note that can't be saved stays open; the reader is told. */
  async function create() {
    if (!draft?.text.trim() || saving.current) return;
    saving.current = true;
    try {
      await onCreate(pageNumber, draft.y, draft.text, tags);
      setDraft(null);
      setTags([]);
    } catch {
      // said by the reader, and the note is still here
    } finally {
      saving.current = false;
    }
  }
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const column = useRef<HTMLDivElement>(null);
  // How far down the pointer is on an empty part of the margin, where a click adds a note.
  const [pointed, setPointed] = useState<number | null>(null);

  const anchors = [
    ...notes.map((n) => ({ id: n.id, y: n.y })),
    ...teamNotes.map((n) => ({ id: n.id, y: n.y ?? 0 })),
    ...(draft ? [{ id: "draft", y: draft.y }] : []),
  ].sort((a, b) => a.y - b.y);
  const layoutKey = anchors.map((a) => `${a.id}:${a.y}`).join("|") + `|${editing?.id}|${height}`;

  // Place each note beside its anchor, pushing it down only as far as needed to avoid overlap.
  // Positions are written straight to the DOM because they depend on rendered note heights,
  // which change whenever the column gets narrower or wider (e.g. when the side panel is resized).
  useLayoutEffect(() => {
    const element = column.current;
    if (!element) return;
    const place = () => {
      let floor = 0;
      const placed = Array.from(element.querySelectorAll<HTMLElement>("[data-note]")).sort(
        (a, b) => Number(a.dataset.y) - Number(b.dataset.y),
      );
      for (const note of placed) {
        const top = Math.max(Number(note.dataset.y) * element.offsetHeight, floor);
        note.style.top = `${top}px`;
        floor = top + note.offsetHeight + 8;
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    element.querySelectorAll("[data-note]").forEach((note) => observer.observe(note));
    return () => observer.disconnect();
  }, [layoutKey, height]);

  return (
    <div
      ref={column}
      className="marginColumn"
      style={{ height: cssHeight }}
      aria-label={`Margin notes for page ${pageNumber}`}
      onClick={(event) => {
        if (event.target !== event.currentTarget || draft) return;
        const rect = event.currentTarget.getBoundingClientRect();
        setDraft({ y: Math.min(0.98, Math.max(0, (event.clientY - rect.top) / height)), text: "" });
      }}
      onMouseMove={(event) => {
        const free = event.target === event.currentTarget && !draft;
        setPointed(free ? event.clientY - event.currentTarget.getBoundingClientRect().top : null);
      }}
      onMouseLeave={() => setPointed(null)}
    >
      <span className="marginHeading" aria-hidden>
        <MarginIcon />
        Margin notes
      </span>
      {pointed !== null && !draft && (
        <span className="marginAdd" style={{ top: pointed }} aria-hidden>
          <Plus />
          Add margin note
        </span>
      )}
      {notes.map((note) => (
        <article key={note.id} data-note={note.id} data-y={note.y} className={`marginNote ${editing?.id === note.id ? "editing" : ""}`} style={{ top: note.y * height }}>
          <NoteLabel />
          {editing?.id === note.id ? (
            <>
              <NoteEditor
                label="Edit margin note"
                value={editing.text}
                onChange={(text) => {
                  setEditing({ id: note.id, text });
                  keepDraft(marginDraft(note.id), text, note.text);
                }}
                autoFocus
                rows={4}
                onSubmit={() => {
                  if (editing.text.trim()) onUpdate(note, editing.text);
                  setEditing(null);
                }}
                onCancel={() => {
                  dropDraft(marginDraft(note.id));
                  setEditing(null);
                }}
              />
              <div className="tipActions">
                <button
                  className="button small primary"
                  onClick={() => {
                    if (editing.text.trim()) onUpdate(note, editing.text);
                    setEditing(null);
                  }}
                >
                  Save
                </button>
                <button className="textButton danger" onClick={() => onDelete(note)}>
                  Delete
                </button>
              </div>
            </>
          ) : (
            <div
              role="button"
              tabIndex={0}
              className="marginNoteBody"
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("a")) return;
                setEditing({ id: note.id, text: readDraft(marginDraft(note.id)) ?? note.text });
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") setEditing({ id: note.id, text: readDraft(marginDraft(note.id)) ?? note.text });
              }}
            >
              <Markdown text={note.text} />
            </div>
          )}
          <NoteToolbar id={note.id} kind="margin" tags={note.tags} />
        </article>
      ))}
      {teamNotes.map((note) => (
        <article
          key={note.id}
          data-note={note.id}
          data-y={note.y}
          className="marginNote teamMarginNote"
          style={{ top: (note.y ?? 0) * height, "--person": personColor(note.user_id) } as React.CSSProperties}
        >
          <NoteLabel />
          <PersonName userId={note.user_id} name={note.name} />
          <Markdown text={note.text} />
          <button type="button" className="textButton" onClick={() => onTeamNote(note)}>
            {note.replies.length ? replyCount(note) : "Reply"}
          </button>
        </article>
      ))}
      {draft && (
        <article data-note="draft" data-y={draft.y} className="marginNote draft editing" style={{ top: draft.y * height }}>
          <NoteLabel text="New margin note" />
          <NoteEditor
            label="New margin note"
            value={draft.text}
            onChange={(text) => setDraft({ ...draft, text })}
            autoFocus={!restored}
            rows={4}
            placeholder="Write a note. Markdown and [[links]] work."
            onSubmit={() => void create()}
            onCancel={() => setDraft(null)}
          />
          {restored && <p className="hint">You typed this earlier but didn’t save it.</p>}
          <TagEditor tags={tags} onChange={setTags} />
          <div className="tipActions">
            <button
              className="button small primary"
              disabled={!draft.text.trim()}
              onClick={() => void create()}
            >
              Save
            </button>
            <button className="button small" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </article>
      )}
    </div>
  );
}

/** Which part of a quote that runs over a page break stands on this page. */
function flashPart(flash: { page: number; pageEnd?: number | null }, page: number): "start" | "end" | null {
  if (!flash.pageEnd || flash.pageEnd === flash.page) return null;
  return page === flash.page ? "start" : "end";
}

function quoteRects(layer: HTMLElement, page: DOMRect, quote: string, part: "start" | "end" | null = null): Rect[] {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let joined = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    starts.push(joined.length);
    nodes.push(node as Text);
    joined += `${node.textContent ?? ""} `;
  }
  const found = findQuote(joined, quote) ?? (part && findQuotePart(joined, quote, part));
  if (!found) return [];
  const locate = (offset: number): [Text, number] => {
    let index = starts.length - 1;
    while (index > 0 && starts[index] > offset) index -= 1;
    return [nodes[index], Math.min(offset - starts[index], nodes[index].length)];
  };
  const range = document.createRange();
  range.setStart(...locate(found[0]));
  range.setEnd(...locate(found[1]));
  return toPageRects(Array.from(range.getClientRects()), page);
}

function normalize(a: [number, number], b: [number, number]): Box {
  return {
    left: Math.min(a[0], b[0]),
    right: Math.max(a[0], b[0]),
    top: Math.min(a[1], b[1]),
    bottom: Math.max(a[1], b[1]),
  };
}

function boxStyle(box: Box): React.CSSProperties {
  return { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top };
}

function cropCanvas(canvas: HTMLCanvasElement, box: Box, cssWidth: number): string | null {
  const ratio = canvas.width / cssWidth;
  const out = document.createElement("canvas");
  out.width = Math.round((box.right - box.left) * ratio);
  out.height = Math.round((box.bottom - box.top) * ratio);
  const context = out.getContext("2d");
  if (!context || !out.width || !out.height) return null;
  context.drawImage(
    canvas,
    box.left * ratio,
    box.top * ratio,
    out.width,
    out.height,
    0,
    0,
    out.width,
    out.height,
  );
  return out.toDataURL("image/png");
}
