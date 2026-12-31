"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import type { PageSize } from "@/lib/pdf";
import { withKey } from "@/lib/shortcuts";
import type { OutlineEntry } from "@/lib/structure";

import { ChevronLeft, ChevronRight, ListIcon } from "./icons";

type ContentsTab = "outline" | "pages";
const THUMB_WIDTH = 132;

interface ContentsPanelProps {
  doc: PDFDocumentProxy | null;
  sizes: PageSize[];
  outline: OutlineEntry[] | null;
  currentPage: number;
  open: boolean;
  onToggle: () => void;
  onJump: (page: number) => void;
}

/**
 * The paper's own navigation: its outline and page thumbnails. It sits against the paper and
 * moves with it. Closed, it is a labeled rail so it is clear what is hidden there.
 */
export function ContentsPanel(props: ContentsPanelProps) {
  const [tab, setTab] = useState<ContentsTab>("outline");
  if (!props.open) {
    return (
      <div className="contentsRail">
        <button
          className="railButton"
          onClick={props.onToggle}
          aria-expanded={false}
          aria-controls="contents-panel"
          title={withKey("Show outline and pages", "outline")}
        >
          <ListIcon />
          <span>Outline &amp; pages</span>
          <ChevronRight className="railChevron" />
        </button>
      </div>
    );
  }
  return (
    <nav className="contentsPanel" id="contents-panel" aria-label="Outline and pages">
      <div className="contentsHead">
        <div className="contentsTabs" role="tablist">
          {(["outline", "pages"] as const).map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? "active" : ""}
              onClick={() => setTab(id)}
            >
              {id === "outline" ? "Outline" : "Pages"}
            </button>
          ))}
        </div>
        <button
          className="iconButton small"
          onClick={props.onToggle}
          aria-expanded
          aria-label="Hide outline and pages"
          title={withKey("Hide outline and pages", "outline")}
        >
          <ChevronLeft />
        </button>
      </div>
      <div className="contentsBody">
        {tab === "outline" ? <Outline {...props} /> : <Pages {...props} />}
      </div>
    </nav>
  );
}

function Outline({ outline, onJump, currentPage }: ContentsPanelProps) {
  if (outline === null) return <p className="hint">Reading the paper&rsquo;s sections…</p>;
  if (!outline.length) return <p className="hint">No section headings found. Try the Pages tab.</p>;
  // The section you are in is the last one that starts on or before the current page.
  let current = -1;
  outline.forEach((entry, index) => {
    if (entry.page <= currentPage) current = index;
  });
  return (
    <ol className="outlineList">
      {outline.map((entry, index) => (
        <li key={index} className={`level${Math.min(entry.level, 3)}`}>
          <button aria-current={index === current ? "location" : undefined} onClick={() => onJump(entry.page)}>
            <span className="outlineTitle">{entry.title}</span>
            <span className="outlinePage">{entry.page}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function Pages({ doc, sizes, currentPage, onJump }: ContentsPanelProps) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-thumb="${currentPage}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [currentPage]);
  if (!doc) return <p className="hint">Loading pages…</p>;
  return (
    <ol className="thumbList" ref={list}>
      {sizes.map((size, index) => (
        <li key={index} data-thumb={index + 1}>
          <button
            className={currentPage === index + 1 ? "current" : ""}
            aria-current={currentPage === index + 1 ? "page" : undefined}
            aria-label={`Page ${index + 1}`}
            onClick={() => onJump(index + 1)}
          >
            <Thumbnail doc={doc} pageNumber={index + 1} size={size} />
            <span>{index + 1}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function Thumbnail({ doc, pageNumber, size }: { doc: PDFDocumentProxy; pageNumber: number; size: PageSize }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const height = Math.round((THUMB_WIDTH * size.height) / size.width);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setVisible(true), {
      root: element.closest(".contentsBody"),
      rootMargin: "400px 0px",
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let cancelled = false;
    void (async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled || !canvas.current) return;
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: (THUMB_WIDTH / size.width) * ratio });
      canvas.current.width = Math.floor(viewport.width);
      canvas.current.height = Math.floor(viewport.height);
      task = page.render({ canvas: canvas.current, viewport });
      await task.promise.catch(() => undefined);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, doc, pageNumber, size]);

  return <canvas ref={canvas} style={{ width: THUMB_WIDTH, height }} aria-hidden />;
}
