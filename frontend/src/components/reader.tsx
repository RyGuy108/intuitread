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
import { openPdf, readOutline, readStructure, type OpenedPdf, type PageSize } from "@/lib/pdf";
import { outlineFromBlocks, type Block, type OutlineEntry } from "@/lib/structure";

import {
  ChevronLeft,
  Crop,
  Cursor,
  Download,
  Minus,
  PageIcon,
  Pilcrow,
  Plus,
  MarginIcon,
  SidebarRight,
  TextLines,
} from "./icons";
import { ContentsPanel } from "./contents-panel";
import { PdfPage, type Mode } from "./pdf-page";
import {
  DEFAULT_TABS,
  MAX_PANEL,
  MIN_PANEL,
  SidePanel,
  type Dock,
  type ExplainState,
  type Tab,
} from "./side-panel";
import { TextView } from "./text-view";

type View = "pdf" | "text";

interface Layout {
  dock: Dock;
  width: number;
  tabs: Tab[];
  margin: boolean;
}

const LAYOUT_KEY = "intuitread.layout";
const DEFAULT_LAYOUT: Layout = { dock: "right", width: 380, tabs: DEFAULT_TABS, margin: true };

/** Panel side, width, tab order and margin notes are remembered in this browser. */
function loadLayout(): Layout {
  if (typeof window === "undefined") return DEFAULT_LAYOUT;
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>;
    const tabs =
      Array.isArray(saved.tabs) && saved.tabs.length === DEFAULT_TABS.length && DEFAULT_TABS.every((t) => saved.tabs!.includes(t))
        ? saved.tabs
        : DEFAULT_TABS;
    return {
      dock: saved.dock === "left" ? "left" : "right",
      width: Math.min(MAX_PANEL, Math.max(MIN_PANEL, Number(saved.width) || DEFAULT_LAYOUT.width)),
      tabs,
      margin: saved.margin !== false,
    };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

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
  const [openHighlight, setOpenHighlight] = useState<string | null>(null);
  // On narrow screens the panel covers the paper, so it starts closed there.
  const [panelOpen, setPanelOpen] = useState(
    () => typeof window === "undefined" || !window.matchMedia("(max-width: 960px)").matches,
  );
  const [currentPage, setCurrentPage] = useState(1);
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const setLayout = (patch: Partial<Layout>) =>
    setLayoutState((current) => {
      const next = { ...current, ...patch };
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      return next;
    });
  // Collapsed each time a paper opens; the labeled rail shows where it is.
  const [contentsOpen, setContentsOpen] = useState(false);
  const [view, setView] = useState<View>(() =>
    typeof window !== "undefined" && window.localStorage.getItem("intuitread.view") === "text" ? "text" : "pdf",
  );
  const [structure, setStructure] = useState<Block[][] | null>(null);
  const [outline, setOutline] = useState<OutlineEntry[] | null>(null);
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

  // Read the text structure once the PDF is open: it feeds the text view and the outline.
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    void (async () => {
      const pages = await readStructure(doc.pdf, doc.sizes).catch(() => [] as Block[][]);
      if (cancelled) return;
      setStructure(pages);
      const bookmarks = await readOutline(doc.pdf).catch(() => [] as OutlineEntry[]);
      if (!cancelled) setOutline(bookmarks.length ? bookmarks : outlineFromBlocks(pages));
    })();
    return () => {
      cancelled = true;
    };
  }, [doc]);

  function changeView(next: View) {
    setView(next);
    window.localStorage.setItem("intuitread.view", next);
    if (next === "text" && mode === "snip") setMode("select");
    setSelection(null);
    const page = currentPage;
    requestAnimationFrame(() => jumpTo(page, false));
  }

  const reportError = (caught: unknown) => setError((caught as Error).message);

  // Deleting shows an Undo in the Notes tab for a few seconds, which re-creates the item.
  const [undo, setUndo] = useState<{ label: string; run: () => void } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function offerUndo(label: string, run: () => Promise<void>) {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({
      label,
      run: () => {
        setUndo(null);
        run().catch(reportError);
      },
    });
    undoTimer.current = setTimeout(() => setUndo(null), 8000);
  }

  function deleteHighlight(highlight: Highlight) {
    client.deleteHighlight(highlight.id).then(() => {
      setHighlights((all) => all.filter((h) => h.id !== highlight.id));
      offerUndo("Highlight deleted.", async () => {
        const { page_number, rects, quote, note, color } = highlight;
        const restored = await client.createHighlight(paperId, { page_number, rects, quote, note, color });
        setHighlights((all) => [...all, restored]);
      });
    }, reportError);
  }

  function deleteNote(note: MarginNote) {
    client.deleteMarginNote(note.id).then(() => {
      setNotes((all) => all.filter((n) => n.id !== note.id));
      offerUndo("Note deleted.", async () => {
        const restored = await client.createMarginNote(paperId, {
          page_number: note.page_number,
          y: note.y,
          text: note.text,
        });
        setNotes((all) => [...all, restored]);
      });
    }, reportError);
  }

  const runExplain = useCallback(
    async (state: Omit<ExplainState, "loading">, body: Parameters<typeof client.explain>[1]) => {
      const sequence = ++explainSeq.current;
      setTab("explain");
      setPanelOpen(true);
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
      if (event.key === "s" && view === "pdf") setMode("snip");
      if (event.key === "Escape") setSelection(null);
      if (event.key === "]") setPanelOpen((open) => !open);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view]);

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
    const pageRow = startElement?.closest<HTMLElement>("[data-page]");
    const textPage = startElement?.closest(".textPage");
    const pageSurface = startElement?.closest(".pdfPage");
    const inTextLayer = pageSurface && startElement?.closest(".textLayer");
    if (!pageRow || (!textPage && !inTextLayer) || startElement?.closest(".highlightTip")) {
      setSelection(null);
      return;
    }
    const text = current.toString().replace(/-\n(\w)/g, "$1").replace(/\s+/g, " ").trim();
    if (!text) return;
    // In the text view a highlight is anchored by its quote alone; the PDF view finds it again.
    const rects = pageSurface
      ? toPageRects(Array.from(range.getClientRects()), pageSurface.getBoundingClientRect())
      : [];
    if (pageSurface && !rects.length) return;
    const last = range.getBoundingClientRect();
    setSelection({
      page: Number(pageRow.dataset.page),
      text,
      rects,
      y: rects[0]?.y ?? 0,
      // Below the selection, or above it when that would fall off the bottom of the window.
      anchor: {
        x: last.left + last.width / 2,
        y: last.bottom + 56 > window.innerHeight ? Math.max(8, last.top - 48) : last.bottom + 8,
      },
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
      if (withNote) setOpenHighlight(created.id);
    } catch (caught) {
      reportError(caught);
    }
  }

  function jumpTo(page: number, smooth = true) {
    const element = pagesRef.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    element?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    if (!smooth) return;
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
        <Link href="/" className="iconButton" aria-label="Back to library" title="Back to library">
          <ChevronLeft />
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
        <div className="modeSwitch" role="radiogroup" aria-label="View">
          {(
            [
              ["pdf", "PDF", "Original PDF pages", PageIcon],
              ["text", "Text", "Reflowed text: easier to select and read", TextLines],
            ] as const
          ).map(([value, label, hint, ViewIcon]) => (
            <button
              key={value}
              role="radio"
              aria-checked={view === value}
              className={view === value ? "active" : ""}
              onClick={() => changeView(value)}
              title={hint}
            >
              <ViewIcon />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="modeSwitch" role="radiogroup" aria-label="Reading tool">
          {(
            [
              ["select", "Select", "V", Cursor],
              ["paragraph", "Paragraph", "P", Pilcrow],
              ...(view === "pdf" ? ([["snip", "Snip", "S", Crop]] as const) : []),
            ] as const
          ).map(([value, label, key, ToolIcon]) => (
            <button
              key={value}
              role="radio"
              aria-checked={mode === value}
              className={mode === value ? "active" : ""}
              onClick={() => setMode(value)}
              title={`${label} (${key})`}
            >
              <ToolIcon />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <label className="levelPicker">
          <span className="toolbarLabel">Level</span>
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
        <div className="zoom" aria-label="Zoom">
          <button
            className="iconButton small"
            onClick={() => setScaleIndex((i) => Math.max(0, i - 1))}
            aria-label="Zoom out"
            disabled={scaleIndex === 0}
          >
            <Minus />
          </button>
          <span>{Math.round(scale * 100)}%</span>
          <button
            className="iconButton small"
            onClick={() => setScaleIndex((i) => Math.min(SCALES.length - 1, i + 1))}
            aria-label="Zoom in"
            disabled={scaleIndex === SCALES.length - 1}
          >
            <Plus />
          </button>
        </div>
        {doc && (
          <form
            className="pageCounter"
            onSubmit={(event) => {
              event.preventDefault();
              const input = event.currentTarget.elements.namedItem("page") as HTMLInputElement;
              const target = Math.min(doc.sizes.length, Math.max(1, Number(input.value) || 1));
              jumpTo(target);
              input.blur();
            }}
          >
            <label className="visuallyHidden" htmlFor="page-input">
              Go to page
            </label>
            <input id="page-input" name="page" key={currentPage} defaultValue={currentPage} inputMode="numeric" />
            <span>of {doc.sizes.length}</span>
          </form>
        )}
        <a
          className="iconButton"
          href={exportUrl(paper.id)}
          download
          aria-label="Export notes as Markdown"
          title="Export notes as Markdown"
        >
          <Download />
        </a>
        <button
          className={`iconButton ${layout.margin ? "on" : ""}`}
          aria-pressed={layout.margin}
          aria-label={layout.margin ? "Hide margin notes" : "Show margin notes"}
          title={layout.margin ? "Hide margin notes" : "Show margin notes"}
          onClick={() => setLayout({ margin: !layout.margin })}
        >
          <MarginIcon />
        </button>
        <button
          className={`iconButton ${panelOpen ? "on" : ""}`}
          aria-pressed={panelOpen}
          aria-label={panelOpen ? "Hide panel" : "Show panel"}
          onClick={() => setPanelOpen((open) => !open)}
          title={panelOpen ? "Hide panel (])" : "Show panel (])"}
        >
          <SidebarRight />
        </button>
      </div>
      {provider === "demo" && (
        <p className="demoBanner">
          Demo mode. Explanations are placeholders built from the paper&rsquo;s own sentences. Set{" "}
          <code>ANTHROPIC_API_KEY</code> on the API server to use Claude.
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

      <div className={`readerBody ${panelOpen ? "" : "panelClosed"} dock-${layout.dock}`}>
        <ContentsPanel
          doc={doc?.pdf ?? null}
          sizes={doc?.sizes ?? []}
          outline={outline}
          currentPage={currentPage}
          open={contentsOpen}
          onToggle={() => setContentsOpen((open) => !open)}
          onJump={jumpTo}
        />
        <div
          className="pages"
          ref={pagesRef}
          onMouseUp={() => setTimeout(captureSelection, 0)}
          onScroll={(event) => {
            const container = event.currentTarget;
            const middle = container.getBoundingClientRect().top + container.clientHeight / 3;
            const rows = container.querySelectorAll<HTMLElement>("[data-page]");
            for (const row of rows) {
              const rect = row.getBoundingClientRect();
              if (rect.bottom >= middle) {
                const number = Number(row.dataset.page);
                if (number !== currentPage) setCurrentPage(number);
                break;
              }
            }
          }}
        >
          {!doc && <p className="status">Rendering PDF…</p>}
          {doc && view === "text" && !structure && <p className="status">Reading the text…</p>}
          {doc && view === "text" && structure && (
            <TextView
              doc={doc.pdf}
              sizes={doc.sizes}
              pages={structure}
              scale={scale}
              paragraphMode={mode === "paragraph"}
              highlights={highlights}
              notes={layout.margin ? notes : []}
              onParagraph={(page, text, y) =>
                void runExplain(
                  { label: "Paragraph", source: text, page, y },
                  { target: "paragraph", text, level, page_number: page },
                )
              }
              onVisual={(page, image, text, y, label) =>
                void runExplain(
                  { label, image, source: text || undefined, page, y },
                  { target: "snip", image_base64: image, text: text || undefined, level, page_number: page },
                )
              }
              onHighlightNote={(highlight, note) =>
                client.updateHighlight(highlight.id, { note }).then(
                  (updated) => setHighlights((all) => all.map((h) => (h.id === updated.id ? updated : h))),
                  reportError,
                )
              }
              onHighlightDelete={deleteHighlight}
            />
          )}
          {doc &&
            view === "pdf" &&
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
                  openHighlightId={openHighlight}
                  onOpenHandled={() => setOpenHighlight(null)}
                  highlights={highlights.filter((h) => h.page_number === number)}
                  notes={notes.filter((n) => n.page_number === number)}
                  blocks={structure?.[index]}
                  showMargin={layout.margin}
                  onParagraph={(page, text, y) =>
                    void runExplain(
                      { label: "Paragraph", source: text, page, y },
                      { target: "paragraph", text, level, page_number: page },
                    )
                  }
                  onSnip={(page, image, text, y, label) =>
                    void runExplain(
                      { label: label ?? "Snipped region", image, source: text || undefined, page, y },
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
                  onHighlightDelete={deleteHighlight}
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
                  onNoteDelete={deleteNote}
                />
              );
            })}
        </div>
        {panelOpen && (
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
          onDeleteHighlight={deleteHighlight}
          onDeleteNote={deleteNote}
          undo={undo}
          tabOrder={layout.tabs}
          onTabOrder={(tabs) => setLayout({ tabs })}
          dock={layout.dock}
          onDock={(dock) => setLayout({ dock })}
          width={layout.width}
          onWidth={(width) => setLayout({ width })}
        />
        )}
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
            className="button small primary"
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
          <span className="menuDivider" aria-hidden="true" />
          <span className="swatches" aria-label="Highlight">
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
          <span className="menuDivider" aria-hidden="true" />
          <button className="menuButton" onClick={() => void addHighlight("yellow", true)}>
            Add note
          </button>
          <button
            className="menuButton"
            onClick={() => {
              setChatFocus(selection.text);
              setSelection(null);
              setTab("chat");
              setPanelOpen(true);
            }}
          >
            Ask in chat
          </button>
        </div>
      )}
    </div>
  );
}
