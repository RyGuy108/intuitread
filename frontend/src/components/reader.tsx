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
  type ChatMessage,
  type Citation,
  type Paper,
  type Prep,
} from "@/lib/api";
import { readPageSelection, type PageSegment } from "@/lib/page-selection";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { openPdf, readOutline, readStructure, type OpenedPdf, type PageSize } from "@/lib/pdf";
import { outlineFromBlocks, type Block, type OutlineEntry } from "@/lib/structure";

import {
  ChevronLeft,
  Crop,
  Cursor,
  Download,
  Minus,
  Plus,
  MarginIcon,
  SidebarRight,
} from "./icons";
import { ThemePicker } from "./theme-picker";
import { ContentsPanel } from "./contents-panel";
import { PdfPage, type Mode } from "./pdf-page";
import {
  DEFAULT_TABS,
  MAX_PANEL,
  MIN_PANEL,
  SidePanel,
  type ChatState,
  type Dock,
  type PendingTurn,
  type Tab,
} from "./side-panel";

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
    // Keep the reader's tab order; tabs added since it was saved go where they are by default.
    const kept = Array.isArray(saved.tabs) ? saved.tabs.filter((t, i, all) => DEFAULT_TABS.includes(t) && all.indexOf(t) === i) : [];
    const tabs = [...kept];
    DEFAULT_TABS.forEach((t, index) => {
      if (!tabs.includes(t)) tabs.splice(Math.min(index, tabs.length), 0, t);
    });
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
  segments: PageSegment[];
  text: string;
  anchor: { x: number; y: number };
}

/** A passage attached to the chat box, for Explain or a question about it. */
interface Attached {
  text: string;
  page: number;
  /** Where it came from when it is not a selection, e.g. a Cite answer. */
  label?: string;
}

interface ExplainJob {
  label: string;
  page: number;
  source?: string;
  image?: string;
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
  const [tab, setTab] = useState<Tab>("chat");
  const [chat, setChat] = useState<ChatState>({ messages: [], queue: [], error: null, images: {} });
  const [attached, setAttached] = useState<Attached | null>(null);
  const [selection, setSelection] = useState<PendingSelection | null>(null);
  const [pulsePage, setPulsePage] = useState<number | null>(null);
  // A sentence to flash on its page after a jump from a citation.
  const [flash, setFlash] = useState<{ page: number; quote: string; key: number } | null>(null);
  const [citing, setCiting] = useState<string[]>([]);
  const [citeError, setCiteError] = useState<string | null>(null);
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
  const [structure, setStructure] = useState<Block[][] | null>(null);
  const [outline, setOutline] = useState<OutlineEntry[] | null>(null);
  const pagesRef = useRef<HTMLDivElement>(null);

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
      client.chat(paperId),
    ])
      .then(async ([paperData, highlightData, noteData, backlinkData, chatData]) => {
        if (cancelled) return;
        setPaper(paperData);
        setHighlights(highlightData);
        setNotes(noteData);
        setBacklinks(backlinkData);
        setChat({ messages: chatData, queue: [], error: null, images: {} });
        // A paper not yet discussed opens on what to know before reading it.
        if (!highlightData.length && !noteData.length && !chatData.length) setTab("prereqs");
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

  // Read the text structure once the PDF is open: it feeds the outline and equation detection.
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

  function updateHighlightNote(highlight: Highlight, note: string) {
    client.updateHighlight(highlight.id, { note }).then(
      (updated) => setHighlights((all) => all.map((h) => (h.id === updated.id ? updated : h))),
      reportError,
    );
  }

  function updateNote(note: MarginNote, text: string) {
    client.updateMarginNote(note.id, { text }).then(
      (updated) => setNotes((all) => all.map((n) => (n.id === updated.id ? updated : n))),
      reportError,
    );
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

  // Explanations and questions go to one chat, which the backend also keeps as the paper's
  // Markdown memory file. They run one at a time, in order: anything sent while an answer is on
  // its way waits in a queue that the chat shows, and can be cancelled until it starts.
  const jobs = useRef<Array<{ id: string; run: () => Promise<void> }>>([]);
  const draining = useRef(false);
  const nextId = useRef(0);

  const drain = useCallback(async () => {
    if (draining.current) return;
    draining.current = true;
    while (jobs.current.length) {
      const job = jobs.current[0];
      try {
        await job.run();
      } catch (caught) {
        setChat((current) => ({ ...current, error: (caught as Error).message }));
      }
      jobs.current.shift();
      setChat((current) => ({ ...current, queue: current.queue.filter((turn) => turn.id !== job.id) }));
    }
    draining.current = false;
  }, []);

  const enqueue = useCallback(
    (turn: PendingTurn, run: () => Promise<void>) => {
      const id = `q${++nextId.current}`;
      jobs.current.push({ id, run });
      setChat((current) => ({ ...current, queue: [...current.queue, { ...turn, id }], error: null }));
      void drain();
    },
    [drain],
  );

  function cancelQueued(id: string) {
    // The first job is already on its way to the server; only waiting ones can be cancelled.
    if (jobs.current[0]?.id === id) return;
    jobs.current = jobs.current.filter((job) => job.id !== id);
    setChat((current) => ({ ...current, queue: current.queue.filter((turn) => turn.id !== id) }));
  }

  const runExplain = useCallback(
    (job: ExplainJob, body: Omit<Parameters<typeof client.explain>[1], "level" | "save_to_chat" | "label">) => {
      setTab("chat");
      setPanelOpen(true);
      const turn: PendingTurn = { kind: "explain", text: job.source ?? "", label: job.label, page: job.page, image: job.image };
      enqueue(turn, async () => {
        const result = await client.explain(paperId, { ...body, level, save_to_chat: true, label: job.label });
        setChat((current) => ({
          ...current,
          messages: [...current.messages, ...result.messages],
          images:
            job.image && result.messages[0]
              ? { ...current.images, [result.messages[0].id]: job.image }
              : current.images,
        }));
      });
    },
    [paperId, level, enqueue],
  );

  function ask(question: string, options: { outside?: boolean } = {}) {
    const focus = attached;
    setAttached(null);
    enqueue({ kind: "chat", text: question, focus: focus?.text }, async () => {
      const added: ChatMessage[] = await client.ask(paperId, {
        question,
        level,
        focus_text: focus?.text,
        outside: options.outside || undefined,
      });
      setChat((current) => ({ ...current, messages: [...current.messages, ...added] }));
    });
  }

  // IntuitRead reads the paper in the background as soon as it is added. Show how far it got,
  // checking every few seconds until it is done.
  const [prep, setPrep] = useState<Prep | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () =>
      client.prep(paperId).then(
        (status) => {
          if (cancelled) return;
          setPrep(status);
          if (status.state === "reading" || status.state === "idle") timer = setTimeout(check, 3000);
          else if (status.state === "failed") timer = setTimeout(check, 30000);
        },
        () => undefined,
      );
    void check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [paperId]);

  // Cite searches run side by side with the chat: they are quick and read nothing but the paper.
  function cite(question: string) {
    setCiteError(null);
    setCiting((current) => [...current, question]);
    client
      .cite(paperId, question)
      .then(
        (added) => setChat((current) => ({ ...current, messages: [...current.messages, ...added] })),
        (caught: Error) => setCiteError(caught.message),
      )
      .finally(() =>
        setCiting((current) => {
          const index = current.indexOf(question);
          return index === -1 ? current : [...current.slice(0, index), ...current.slice(index + 1)];
        }),
      );
  }

  // Open a Cite answer in the chat: its sentences become the passage the next question (or
  // Explain) is about, and the search itself is already in the shared memory.
  function followUp(question: string, citations: Citation[]) {
    const text = citations.map((c) => `"${c.quote}" (p. ${c.page_number})`).join("\n");
    setAttached({ text, page: citations[0]?.page_number ?? currentPage, label: `Cite: ${question}` });
    setTab("chat");
    setPanelOpen(true);
    setTimeout(() => document.querySelector<HTMLTextAreaElement>(".askForm textarea")?.focus(), 0);
  }

  function explainText(text: string, page: number, label = "Selection") {
    runExplain(
      { label, page, source: text },
      { target: "selection", text, page_number: page },
    );
  }

  // Keyboard shortcuts for the two reading tools.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable], math-field, [role=dialog]") || event.metaKey || event.ctrlKey) return;
      if (event.key === "v" || event.key === "Escape") setMode("select");
      if (event.key === "s") setMode("snip");
      if (event.key === "Escape") setSelection(null);
      if (event.key === "]") setPanelOpen((open) => !open);
      if (event.key === "c") {
        event.preventDefault();
        setTab("cite");
        setPanelOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function captureSelection() {
    if (mode !== "select" || !pagesRef.current) return;
    const current = window.getSelection();
    const read = current && readPageSelection(current, pagesRef.current);
    if (!read) {
      if (!current || current.isCollapsed) setSelection(null);
      return;
    }
    const end = read.end;
    setSelection({
      segments: read.segments,
      text: read.text,
      // Below the end of the selection, or above it when that would fall off the window.
      anchor: {
        x: Math.min(window.innerWidth - 200, Math.max(200, end.left + end.width / 2)),
        y: end.bottom + 56 > window.innerHeight ? Math.max(8, end.top - 48) : end.bottom + 8,
      },
    });
  }

  async function addHighlight(color: HighlightColor, withNote: boolean) {
    if (!selection) return;
    const pending = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    try {
      // A selection that runs onto the next page becomes one highlight per page.
      const created: Highlight[] = [];
      for (const segment of pending.segments) {
        created.push(
          await client.createHighlight(paperId, {
            page_number: segment.page,
            rects: segment.rects,
            quote: segment.text,
            color,
          }),
        );
      }
      setHighlights((current) => [...current, ...created]);
      if (withNote && created[0]) setOpenHighlight(created[0].id);
    } catch (caught) {
      reportError(caught);
    }
  }

  function jumpTo(page: number, smooth = true, quote?: string) {
    const element = pagesRef.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    element?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    if (!smooth) return;
    // The page scrolls on to the sentence once it is found in the text layer.
    if (quote) setFlash({ page, quote, key: Date.now() });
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
        <div className="modeSwitch" role="radiogroup" aria-label="Reading tool">
          {(
            [
              ["select", "Select", "V", Cursor, "Select (V): drag across sentences, even onto the next page"],
              ["snip", "Snip", "S", Crop, "Snip (S): click an equation or figure, or drag a box around anything"],
            ] as const
          ).map(([value, label, , ToolIcon, hint]) => (
            <button
              key={value}
              role="radio"
              aria-checked={mode === value}
              className={mode === value ? "active" : ""}
              onClick={() => setMode(value)}
              title={hint}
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
        <ThemePicker compact />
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
                  flash={flash?.page === number ? flash : null}
                  openHighlightId={openHighlight}
                  onOpenHandled={() => setOpenHighlight(null)}
                  highlights={highlights.filter((h) => h.page_number === number)}
                  notes={notes.filter((n) => n.page_number === number)}
                  blocks={structure?.[index]}
                  showMargin={layout.margin}
                  onSnip={(page, image, text, _y, label) =>
                    runExplain(
                      { label: label ?? "Snipped region", image, source: text || undefined, page },
                      { target: "snip", image_base64: image, text: text || undefined, page_number: page },
                    )
                  }
                  onHighlightNote={updateHighlightNote}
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
                  onNoteUpdate={updateNote}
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
          chat={chat}
          attached={attached?.text ?? null}
          attachedLabel={attached?.label ?? null}
          onClearAttached={() => setAttached(null)}
          citing={citing}
          citeError={citeError}
          onCite={cite}
          onFollowUp={followUp}
          onClearCite={() =>
            void client.clearChat(paper.id, "cite").then(
              () => setChat((current) => ({ ...current, messages: current.messages.filter((m) => m.kind !== "cite") })),
              reportError,
            )
          }
          pdf={doc ? { doc: doc.pdf, sizes: doc.sizes } : null}
          structure={structure}
          onExplainImage={(image, page, label, text) =>
            runExplain(
              { label, image, source: text || undefined, page },
              { target: "snip", image_base64: image, text: text || undefined, page_number: page },
            )
          }
          onAsk={ask}
          onCancelQueued={cancelQueued}
          prep={prep}
          onExplainAttached={() => {
            if (!attached) return;
            const passage = attached;
            setAttached(null);
            explainText(passage.text, passage.page, passage.label ? "Cited sentences" : "Selection");
          }}
          onClearChat={() =>
            void client.clearChat(paper.id).then(() => {
              // Waiting questions go too; the one already on its way still lands.
              jobs.current = jobs.current.slice(0, 1);
              setChat((current) => ({
                messages: current.messages.filter((m) => m.kind === "cite"),
                queue: current.queue.slice(0, 1),
                error: null,
                images: {},
              }));
            }, reportError)
          }
          onJump={(page, quote) => jumpTo(page, true, quote)}
          onSummary={saveSummary}
          highlights={highlights}
          notes={notes}
          backlinks={backlinks}
          onDeleteHighlight={deleteHighlight}
          onDeleteNote={deleteNote}
          onUpdateHighlightNote={updateHighlightNote}
          onUpdateNote={updateNote}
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
              explainText(pending.text, pending.segments[0].page);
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
              setAttached({ text: selection.text, page: selection.segments[0].page });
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
