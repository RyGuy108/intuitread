"use client";

import Link from "next/link";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  client,
  exportUrl,
  LEVELS,
  pdfUrl,
  type Backlink,
  type Highlight,
  type HighlightColor,
  type Level,
  type MarginNote,
  type Paper,
} from "@/lib/api";
import { toPageRects } from "@/lib/geometry";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { openPdf, type OpenedPdf, type PageSize } from "@/lib/pdf";

import { PdfPage, type Mode } from "./pdf-page";
import { SidePanel, type ExplainState, type Tab } from "./side-panel";

interface PendingSelection {
  page: number;
  text: string;
  rects: ReturnType<typeof toPageRects>;
  y: number;
  anchor: { x: number; y: number };
}

const SCALES = [0.8, 1, 1.2, 1.4, 1.7, 2];

export function Reader({ paperId }: { paperId: string }) {
  const [paper, setPaper] = useState<Paper | null>(null);
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; sizes: PageSize[] } | null>(null);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [notes, setNotes] = useState<MarginNote[]>([]);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("select");
  const [scaleIndex, setScaleIndex] = useState(2);
  const [level, setLevel] = useState<Level>(() => {
    if (typeof window === "undefined") return "undergrad";
    const stored = window.localStorage.getItem("intuitread.level");
    return LEVELS.find((l) => l.value === stored)?.value ?? "undergrad";
  });
  const [tab, setTab] = useState<Tab>("explain");
  const [explain, setExplain] = useState<ExplainState | null>(null);
  const [chatFocus, setChatFocus] = useState<string | null>(null);
  const [selection, setSelection] = useState<PendingSelection | null>(null);
  const [pulsePage, setPulsePage] = useState<number | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const pagesRef = useRef<HTMLDivElement>(null);
  const explainSeq = useRef(0);

  useEffect(() => {
    client.aiStatus().then((status) => setProvider(status.provider), () => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let opened: OpenedPdf | null = null;
    Promise.all([
      client.paper(paperId),
      client.highlights(paperId),
      client.marginNotes(paperId),
      client.backlinks(paperId),
    ])
      .then(async ([paperData, highlightData, noteData, backlinkData]) => {
        if (cancelled) return;
        setPaper(paperData);
        setHighlights(highlightData);
        setNotes(noteData);
        setBacklinks(backlinkData);
        const loaded = await openPdf(pdfUrl(paperId));
        opened = loaded;
        if (!cancelled) setDoc({ pdf: loaded.doc, sizes: loaded.sizes });
      })
      .catch((caught: Error) => !cancelled && setError(caught.message));
    return () => {
      cancelled = true;
      void (opened as OpenedPdf | null)?.destroy();
    };
  }, [paperId]);

  const reportError = (caught: unknown) => setError((caught as Error).message);

  const runExplain = useCallback(
    async (state: Omit<ExplainState, "loading">, body: Parameters<typeof client.explain>[1]) => {
      const sequence = ++explainSeq.current;
      setTab("explain");
      setExplain({ ...state, loading: true });
      try {
        const result = await client.explain(paperId, body);
        if (sequence === explainSeq.current) setExplain({ ...state, loading: false, result });
      } catch (caught) {
        if (sequence === explainSeq.current) {
          setExplain({ ...state, loading: false, error: (caught as Error).message });
        }
      }
    },
    [paperId],
  );

  // Keyboard shortcuts for the three reading modes.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]") || event.metaKey || event.ctrlKey) return;
      if (event.key === "v" || event.key === "Escape") setMode("select");
      if (event.key === "p") setMode("paragraph");
      if (event.key === "s") setMode("snip");
      if (event.key === "Escape") setSelection(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function captureSelection() {
    if (mode !== "select") return;
    const current = window.getSelection();
    if (!current || current.isCollapsed || !current.rangeCount) {
      setSelection(null);
      return;
    }
    const range = current.getRangeAt(0);
    const startElement =
      range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const pageSurface = startElement?.closest(".pdfPage");
    const pageRow = startElement?.closest<HTMLElement>("[data-page]");
    if (!pageSurface || !pageRow || !startElement?.closest(".textLayer")) {
      setSelection(null);
      return;
    }
    const text = current.toString().replace(/-\n(\w)/g, "$1").replace(/\s+/g, " ").trim();
    if (!text) return;
    const pageBox = pageSurface.getBoundingClientRect();
    const rects = toPageRects(Array.from(range.getClientRects()), pageBox);
    if (!rects.length) return;
    const last = range.getBoundingClientRect();
    setSelection({
      page: Number(pageRow.dataset.page),
      text,
      rects,
      y: rects[0].y,
      anchor: { x: last.left + last.width / 2, y: last.bottom + 8 },
    });
  }

  async function addHighlight(color: HighlightColor, withNote: boolean) {
    if (!selection) return;
    const pending = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    try {
      const created = await client.createHighlight(paperId, {
        page_number: pending.page,
        rects: pending.rects,
        quote: pending.text,
        color,
      });
      setHighlights((current) => [...current, created]);
      if (withNote) {
        const note = window.prompt("Note for this highlight (Markdown, [[links]] work):");
        if (note?.trim()) {
          const updated = await client.updateHighlight(created.id, { note });
          setHighlights((current) => current.map((h) => (h.id === updated.id ? updated : h)));
        }
      }
    } catch (caught) {
      reportError(caught);
    }
  }

  function jumpTo(page: number) {
    const element = pagesRef.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    element?.scrollIntoView({ behavior: "smooth", block: "start" });
    setPulsePage(page);
    setTimeout(() => setPulsePage(null), 1500);
  }

  const saveSummary = useCallback(
    (summary: string) => {
      client.updatePaper(paperId, { summary }).then(
        (updated) => setPaper(updated),
        (caught: Error) => setError(caught.message),
      );
    },
    [paperId],
  );

  if (error && !paper) {
    return (
      <div className="readerError">
        <p className="error" role="alert">{error}</p>
        <Link href="/">Back to the library</Link>
      </div>
    );
  }
  if (!paper) return <p className="status loadingPage">Opening paper…</p>;

  const scale = SCALES[scaleIndex];

  return (
    <div className="reader">
      <div className="readerBar">
        <Link href="/" className="back" aria-label="Back to library" title="Back to library">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
            <path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Library
        </Link>
        {editingTitle ? (
          <input
            className="titleInput"
            aria-label="Paper title"
            defaultValue={paper.title}
            autoFocus
            onBlur={(event) => {
              setEditingTitle(false);
              const title = event.target.value.trim();
              if (title && title !== paper.title) {
                client.updatePaper(paper.id, { title }).then((updated) => {
                  setPaper(updated);
                  void refreshPaperTitles();
                }, reportError);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") setEditingTitle(false);
            }}
          />
        ) : (
          <h1 className="readerTitle" title="Click to rename" onClick={() => setEditingTitle(true)}>
            {paper.title}
          </h1>
        )}
        <label className="levelPicker">
          <span>Explain for</span>
          <select
            value={level}
            onChange={(event) => {
              const next = event.target.value as Level;
              setLevel(next);
              window.localStorage.setItem("intuitread.level", next);
            }}
          >
            {LEVELS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <a className="secondaryButton" href={exportUrl(paper.id)} download>
          Export Markdown
        </a>
      </div>
      {provider === "demo" && (
        <p className="demoBanner">
          Demo mode: explanations are placeholders. Set <code>ANTHROPIC_API_KEY</code> on the API server for real ones.
        </p>
      )}
      {error && (
        <p className="error floating" role="alert">
          {error}{" "}
          <button className="textButton" onClick={() => setError(null)}>
            Dismiss
          </button>
        </p>
      )}

      <div className="readerBody">
        <div className="pagesWrap">
        <div className="pages" ref={pagesRef} onMouseUp={() => setTimeout(captureSelection, 0)}>
          {!doc && <p className="status">Rendering PDF…</p>}
          {doc &&
            doc.sizes.map((size, index) => {
              const number = index + 1;
              return (
                <PdfPage
                  key={number}
                  doc={doc.pdf}
                  pageNumber={number}
                  size={size}
                  scale={scale}
                  mode={mode}
                  pulse={pulsePage === number}
                  highlights={highlights.filter((h) => h.page_number === number)}
                  notes={notes.filter((n) => n.page_number === number)}
                  onParagraph={(page, text, y) =>
                    void runExplain(
                      { label: "Paragraph", source: text, page, y },
                      { target: "paragraph", text, level, page_number: page },
                    )
                  }
                  onSnip={(page, image, text, y) =>
                    void runExplain(
                      { label: "Snipped region", image, source: text || undefined, page, y },
                      {
                        target: "snip",
                        image_base64: image,
                        text: text || undefined,
                        level,
                        page_number: page,
                      },
                    )
                  }
                  onHighlightNote={(highlight, note) =>
                    client.updateHighlight(highlight.id, { note }).then(
                      (updated) => setHighlights((all) => all.map((h) => (h.id === updated.id ? updated : h))),
                      reportError,
                    )
                  }
                  onHighlightDelete={(highlight) =>
                    client.deleteHighlight(highlight.id).then(
                      () => setHighlights((all) => all.filter((h) => h.id !== highlight.id)),
                      reportError,
                    )
                  }
                  onNoteCreate={async (page, y, text) => {
                    try {
                      const created = await client.createMarginNote(paper.id, { page_number: page, y, text });
                      setNotes((all) => [...all, created]);
                    } catch (caught) {
                      reportError(caught);
                      throw caught;
                    }
                  }}
                  onNoteUpdate={(note, text) =>
                    client.updateMarginNote(note.id, { text }).then(
                      (updated) => setNotes((all) => all.map((n) => (n.id === updated.id ? updated : n))),
                      reportError,
                    )
                  }
                  onNoteDelete={(note) =>
                    client.deleteMarginNote(note.id).then(
                      () => setNotes((all) => all.filter((n) => n.id !== note.id)),
                      reportError,
                    )
                  }
                />
              );
            })}
        </div>
        <div className="dock" role="toolbar" aria-label="Reading tools">
          <div className="modeSwitch" role="radiogroup" aria-label="Reading tool">
            {(
              [
                ["select", "Select", "V"],
                ["paragraph", "Paragraph", "P"],
                ["snip", "Snip", "S"],
              ] as const
            ).map(([value, label, key]) => (
              <button
                key={value}
                role="radio"
                aria-checked={mode === value}
                className={mode === value ? "active" : ""}
                onClick={() => setMode(value)}
                title={`${label} (${key})`}
              >
                {label}
                <kbd>{key}</kbd>
              </button>
            ))}
          </div>
          <span className="dockDivider" aria-hidden />
          <div className="zoom" aria-label="Zoom">
            <button onClick={() => setScaleIndex((i) => Math.max(0, i - 1))} aria-label="Zoom out" disabled={scaleIndex === 0}>
              −
            </button>
            <span>{Math.round(scale * 100)}%</span>
            <button
              onClick={() => setScaleIndex((i) => Math.min(SCALES.length - 1, i + 1))}
              aria-label="Zoom in"
              disabled={scaleIndex === SCALES.length - 1}
            >
              +
            </button>
          </div>
        </div>
        </div>
        <SidePanel
          tab={tab}
          onTab={setTab}
          paper={paper}
          level={level}
          explain={explain}
          onJump={jumpTo}
          chatFocus={chatFocus}
          onClearFocus={() => setChatFocus(null)}
          onFollowUp={(focus) => {
            setChatFocus(focus);
            setTab("chat");
          }}
          onSaveExplanation={(state) => {
            if (!state.page || !state.result) return;
            const text = `**AI (${LEVELS.find((l) => l.value === state.result!.level)?.label}):** ${state.result.explanation}`;
            client
              .createMarginNote(paper.id, { page_number: state.page, y: state.y ?? 0, text })
              .then((created) => {
                setNotes((all) => [...all, created]);
                jumpTo(state.page!);
              }, reportError);
          }}
          onSummary={saveSummary}
          highlights={highlights}
          notes={notes}
          backlinks={backlinks}
        />
      </div>

      {selection && (
        <div
          className="selectionMenu"
          role="toolbar"
          aria-label="Selected text"
          style={{ left: selection.anchor.x, top: selection.anchor.y }}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <button
            className="menuPrimary"
            onClick={() => {
              const pending = selection;
              setSelection(null);
              void runExplain(
                { label: "Selection", source: pending.text, page: pending.page, y: pending.y },
                { target: "selection", text: pending.text, level, page_number: pending.page },
              );
            }}
          >
            Explain
          </button>
          <span className="swatches" role="group" aria-label="Highlight">
            {(["yellow", "green", "blue", "pink"] as const).map((color) => (
              <button
                key={color}
                className={`swatch hl-${color}`}
                aria-label={`Highlight ${color}`}
                title={`Highlight (${color})`}
                onClick={() => void addHighlight(color, false)}
              />
            ))}
          </span>
          <button className="menuButton" onClick={() => void addHighlight("yellow", true)}>
            Add note
          </button>
          <button
            className="menuButton"
            onClick={() => {
              setChatFocus(selection.text);
              setSelection(null);
              setTab("chat");
            }}
          >
            Ask
          </button>
        </div>
      )}
    </div>
  );
}
