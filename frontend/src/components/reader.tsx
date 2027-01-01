"use client";

import Link from "next/link";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { openPaperPdf, storedLevel, whenIdle } from "@/lib/ahead";
import { openFeedback } from "@/lib/feedback";
import { keepWhileReading } from "@/lib/keep-while-reading";
import { laterComponent, loadTheRest } from "@/lib/later";
import { LiveAnswerStore } from "@/lib/live-answer";
import {
  ApiError,
  client,
  exportUrl,
  type AIStatus,
  type ReadingStatus,
  type Backlink,
  type Highlight,
  type HighlightColor,
  type Level,
  type MarginNote,
  type ChangesMade,
  type ChatMessage,
  type Citation,
  type Paper,
  type PaperInTeam,
  type ReaderNote,
  type Rect,
  type Repository,
  type KnownReference,
} from "@/lib/api";
import { pageLocator } from "@/lib/citation";
import { citationContext, citedEntries, type CitedPlace } from "@/lib/cited-passage";
import { noteClip, sendClip, workOf, writeClip, type Clip } from "@/lib/notebook-clips";
import { figureOf, shareOpenPaper } from "@/lib/notebook-figures";
import { paperIn } from "@/lib/notebook-tabs";
import type { Cut } from "@/lib/notebook-schema";
import { addToEnd } from "@/lib/notebook-append";
import { notebookNow, rememberNotebook, useNotebookBeside } from "@/lib/notebook-beside";
import { libraryPapers, notebooks, refreshNotes, refreshUses, useNotebookUses } from "@/lib/notebook-store";
import { goToUse, usesOfNote } from "@/lib/notebook-trail";
import { sendClipElsewhere, useNotebookElsewhere } from "@/lib/notebook-windows";
import { changeAddress, type PassageTarget } from "@/lib/passage-link";
import { drawFirstPage } from "@/lib/first-page";
import { isComposing } from "@/lib/composing";
import { afterFirstPage } from "@/lib/draw-order";
import { dropDraft, highlightDraft, marginDraft, readDraft, remember } from "@/lib/drafts";
import { answeredBy, hardHint, ownModelNotice } from "@/lib/model-choice";
import { readPageSelection, snapToWords, type PageSegment } from "@/lib/page-selection";
import { barTop, scrolled, type SelectedPlace } from "@/lib/selection-place";
import { isTyping, shortcutOf, withKey, type ShortcutId } from "@/lib/shortcuts";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { readOutline, readStructure, type PageSize } from "@/lib/pdf";
import { readPaperLinks, type PaperObject } from "@/lib/objects";
import type { Anchor } from "@/lib/preview-place";
import type { LinkReader, LinkTarget, PageLink } from "@/lib/references";
import { tourSeen } from "@/lib/tour";
import { useOnReturn, withNew, withSaved } from "@/lib/use-on-return";
import { useZoom } from "@/lib/use-zoom";
import { forgetSpot, isReturn, keepSpot, leftPlace, readSince, readSpot, type PagePlace, type Spot } from "@/lib/workspace";
import { useRoom } from "@/lib/use-room";
import { beReading, beWindow, BLOCKED, canOpenWindows, hasWindow, notebookWindow, openNotebookWindow, openPaperWindow, paperWindow, type Place } from "@/lib/windows";
import { clampZoom, MAX_ZOOM, MIN_ZOOM } from "@/lib/zoom";
import { outlineFromBlocks, type Block, type OutlineEntry } from "@/lib/structure";

import {
  ChevronLeft,
  ChevronRight,
  Close,
  Columns,
  Crop,
  Cursor,
  Download,
  GridIcon,
  FeedbackIcon,
  HelpIcon,
  KeyboardIcon,
  MarginIcon,
  Minus,
  More,
  NotebookIcon,
  Pencil,
  Plus,
  PopOut,
  QuoteIcon,
  SidebarRight,
  Search,
} from "./icons";
import { CiteTools, SelectionCite } from "./cite-tools";
import { MathText } from "./math-text";
import type { Finding } from "./find-panel";
import { NoteToolsProvider, type NoteTools } from "./note-tags";
import { KeptObject, ObjectPreview } from "./object-preview";
import { Dialog } from "./dialog";
import { Menu } from "./menu";
import { CreditMeter } from "./credits";
import { ContentsPanel } from "./contents-panel";
import { FoldsProvider } from "./fold";
import { FolderTrail } from "./folder-trail";
import { ResearchQuestion } from "./research-question";
import { PdfPage, type Mode } from "./pdf-page";
import {
  MAX_PANEL,
  MIN_PANEL,
  PanelRail,
  SidePanel,
  TABS,
  type AskOptions,
  type ChatState,
  type FailedTurn,
  type Dock,
  type PendingTurn,
  type Tab,
} from "./side-panel";
import { SharingProvider, type Sharing } from "./team-notes";
import { commandKey } from "./tab-switcher";
import { READER_TOUR, READER_TOUR_NARROW, Tour } from "./tour";

// Not on screen when a paper opens, so the paper doesn't wait for their code.
const PaperDetailsDialog = laterComponent(() => import("./paper-details").then((code) => code.PaperDetailsDialog));
const ModelSettingsDialog = laterComponent(() => import("./model-settings").then((code) => code.ModelSettingsDialog));
const NotebookPicker = laterComponent(() => import("./notebook-picker").then((code) => code.NotebookPicker));
const NotebookChoice = laterComponent(() => import("./notebook-choice").then((code) => code.NotebookChoice));
const FiguresView = laterComponent(() => import("./gallery-panel").then((code) => code.FiguresView));
const ShortcutsDialog = laterComponent(() => import("./shortcuts-dialog").then((code) => code.ShortcutsDialog));

interface Layout {
  dock: Dock;
  width: number;
  margin: boolean;
  /** Teammates' shared notes on the pages. */
  team: boolean;
}

const LAYOUT_KEY = "intuitread.layout";
const DEFAULT_LAYOUT: Layout = { dock: "right", width: 380, margin: true, team: true };

/** Panel side, width and margin notes are remembered in this browser. */
function loadLayout(): Layout {
  if (typeof window === "undefined") return DEFAULT_LAYOUT;
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>;
    return {
      dock: saved.dock === "left" ? "left" : "right",
      width: Math.min(MAX_PANEL, Math.max(MIN_PANEL, Number(saved.width) || DEFAULT_LAYOUT.width)),
      margin: saved.margin !== false,
      team: saved.team !== false,
    };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

interface PendingSelection {
  segments: PageSegment[];
  text: string;
  place: SelectedPlace;
}

/** A passage attached to the chat box, for Explain or a question about it. */
interface Attached {
  text: string;
  page: number;
  /** Where it came from when it is not a selection, e.g. a Cite answer. */
  label?: string;
  /** A snipped region (PNG data URL): questions about it go to the model with the picture. */
  image?: string;
}

/** A region just snipped, waiting for the reader to explain it or ask about it. */
interface SnipChoice {
  page: number;
  /** Where it is on the page, in the PDF's own units. */
  box: Cut["box"];
  image: string;
  text: string;
  label: string;
  anchor: { x: number; y: number };
}

interface ExplainJob {
  label: string;
  page: number;
  source?: string;
  image?: string;
  question?: string;
}

const CITE_HINT = "Copy this passage with its citation, or only the citation";

/** How high the page in a row is. The margin beside it can be higher while notes in it are open. */
const pageHeight = (row: HTMLElement) => row.querySelector<HTMLElement>(".pdfPage")?.offsetHeight ?? row.offsetHeight;

/** Reloading the page later should open it where the reader is by then. */
const AT_NO_PLACE = { page: null, quote: null };
const SUMMARY_NOT_SAVED = "Your summary is not saved yet, and is kept in this browser until it is.";
const TEAM_REFRESH_MS = 30_000;

const windowWidth = () => (typeof window === "undefined" ? 1440 : window.innerWidth);
/** On a phone each side has the whole window. */
const widthOf = (share: number) => (windowWidth() > 760 ? windowWidth() * share : windowWidth());

const usualScale = (spot: Spot | null) => (spot ? clampZoom(spot.scale) : 1.2);
/** The usual size, or with little room the largest one at which a Letter page (612 pt) fits its width. */
function startingScale(spot: Spot | null, width: number, split: boolean): number {
  if (width > 760 && !split) return usualScale(spot);
  const room = width - (width > 760 ? 128 : 100); // the rails on both sides and the padding around the page
  return Math.min(usualScale(spot), clampZoom(Math.floor((room / 612) * 100) / 100));
}

export interface ReaderProps {
  paperId: string;
  /** Where in the paper to start. Another one, once it is open, brings it to that place. */
  arrival: PassageTarget;
  /** It has a window to itself, beside the one with the library. */
  alone: boolean;
  /** Whether the keys are for it, and not for another paper beside it. */
  inUse: boolean;
  /** What is beside it: a notebook or another paper, `CHOOSE` for as long as no notebook is chosen, or nothing. */
  beside: string | null;
  /** The part of the window's width that it starts with. */
  share: number;
  /** At the start of the bar, and at its end. */
  lead: React.ReactNode;
  end: React.ReactNode;
  /** To open something beside it. */
  onBeside: () => void;
  /** Shows a notebook beside it, or the choice of one. The paper can stay the one in use. */
  onNotebook: (notebookId: string | null, stays: boolean) => void;
  onCloseNotebook: () => void;
  /** It has its own window now, or was deleted: it has no more business here. */
  onLeave: () => void;
  onTitle: (title: string) => void;
}

/** A paper. It is drawn again only for what changes in it, and not for each change on the screen. */
export const Reader = memo(function Reader({ paperId, arrival, alone, inUse, beside, share, lead, end, onBeside, onNotebook, onCloseNotebook, onLeave, onTitle }: ReaderProps) {
  // How the paper was left. Its place and zoom come back whenever it is opened; the panel, its tab
  // and what was open in it only when the app itself was closed or reloaded with the paper in it.
  const [spot] = useState(() => readSpot(paperId));
  const [returned] = useState(() => (typeof window !== "undefined" && isReturn(paperId) ? spot : null));
  const [paper, setPaper] = useState<Paper | null>(null);
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; sizes: PageSize[] } | null>(null);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [notes, setNotes] = useState<MarginNote[]>([]);
  /** The page to start a margin note on, asked for from the keyboard. */
  const [noteStart, setNoteStart] = useState<number | null>(null);
  // The team folders the paper is in, and what is shared there.
  const [places, setPlaces] = useState<PaperInTeam[]>([]);
  const [teamFocus, setTeamFocus] = useState<{ id: string; key: number } | null>(null);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("select");
  const [level, setLevel] = useState<Level>(storedLevel);
  const [tab, setTab] = useState<Tab>(() => ([...TABS, "team"] as Tab[]).find((each) => each === returned?.tab) ?? "overview");
  const [findText, setFindText] = useState("");
  const [figuresOpen, setFiguresOpen] = useState(returned?.figuresOpen ?? false);
  const [chat, setChat] = useState<ChatState>({ messages: [], queue: [], failed: [], images: {} });
  const [attached, setAttached] = useState<Attached | null>(null);
  const [snipChoice, setSnipChoice] = useState<SnipChoice | null>(null);
  // Where the pointer was let go, so the snip menu opens next to the box just drawn.
  const lastPointer = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const onUp = (event: PointerEvent) => (lastPointer.current = { x: event.clientX, y: event.clientY });
    window.addEventListener("pointerup", onUp, true);
    return () => window.removeEventListener("pointerup", onUp, true);
  }, []);
  const [selection, setSelection] = useState<PendingSelection | null>(null);
  // The selection menu floats over the window, so it has to be moved along when the pages scroll.
  const scrolledTo = useRef(0);
  function moveSelectionMenu(top: number) {
    const moved = top - scrolledTo.current;
    scrolledTo.current = top;
    if (!moved || !selection) return;
    setSelection((current) => (current ? { ...current, place: scrolled(current.place, moved) } : current));
  }
  const [pulsePage, setPulsePage] = useState<number | null>(null);
  // A sentence to flash on its page after a jump from a citation.
  const [flash, setFlash] = useState<{ page: number; pageEnd?: number | null; quote?: string; box?: Rect; key: number } | null>(null);
  // The paper's links (citations above all), and where the reader was before following one.
  const [links, setLinks] = useState<LinkReader | null>(null);
  const [cameFrom, setCameFrom] = useState<{ page: number; fraction: number } | null>(null);
  // The citation that was followed to the reference list, to look into from there.
  const [followed, setFollowed] = useState<{ link: PageLink; page: number } | null>(null);
  // A figure, table or equation shown beside the words that name it, or outlined on its page when
  // it is in view already; and one kept open in the side panel.
  const [preview, setPreview] = useState<{ object: PaperObject; anchor: Anchor; enlarged?: boolean } | null>(null);
  const [outlined, setOutlined] = useState<PaperObject | null>(null);
  const [kept, setKept] = useState<PaperObject | null>(null);
  const overPreview = useRef(false);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (previewTimer.current && clearTimeout(previewTimer.current)), []);
  useEffect(() => {
    if (!preview) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest(".objectPreview")) setPreview(null);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setPreview(null);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [preview]);
  // What the library knows of the works this paper cites, by citation.
  const [known, setKnown] = useState<Map<PageLink, KnownReference>>(new Map());
  // The citation whose cited paper is being looked into, in the side panel.
  const [citation, setCitation] = useState<CitedPlace | null>(null);
  const [citing, setCiting] = useState<Finding[]>([]);
  const lastFind = useRef(0);
  const [citeFailed, setCiteFailed] = useState<Array<{ question: string; reason: string }>>([]);
  const [aiStatus, setAiStatus] = useState<AIStatus | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [openHighlight, setOpenHighlight] = useState<string | null>(null);
  // Opened from a search result, say: the passage to show first.
  const [start] = useState(arrival);
  const room = () => widthOf(share);
  const { measure, className: roomClass, narrow, small } = useRoom(room);
  const root = useRef<HTMLDivElement | null>(null);
  const setRoot = useCallback(
    (element: HTMLDivElement | null) => {
      root.current = element;
      return measure(element);
    },
    [measure],
  );
  const bookBeside = beside && !paperIn(beside) ? beside : null;
  // With little room, or something beside the paper, the panel starts closed, unless the reader came
  // for their summary, which is in it. It is as it was once there is room again.
  const tight = narrow || beside !== null;
  const [panel, setPanel] = useState(() => ({
    tight: start.summary || (!!returned?.narrow && returned.panelOpen),
    roomy: start.summary || !returned || returned.narrow || returned.panelOpen,
  }));
  const panelOpen = tight ? panel.tight : panel.roomy;
  // Closed, the companion leaves a strip with its tabs. Only the strip's cross takes that away too,
  // until the companion is opened again.
  const [panelHidden, setPanelHidden] = useState(returned?.panelHidden ?? false);
  const setPanelOpen = useCallback(
    (open: boolean) => {
      setPanel((now) => ({ ...now, [tight ? "tight" : "roomy"]: open }));
      setPanelHidden(false);
    },
    [tight],
  );
  // "auto" opens the first-time guide once the first paper is on screen; the ⋯ menu opens it again.
  const [tour, setTour] = useState<"auto" | "open" | "closed">("auto");
  const showsTour = !!doc && inUse && (tour === "open" || (tour === "auto" && !tourSeen("reader")));
  // On narrow screens the tour points at the button that opens the panel, not into the panel.
  // Two of its steps point into the panel, so the panel shows meanwhile even when it is closed.
  const panelShown = panelOpen || (showsTour && !narrow);
  const [currentPage, setCurrentPage] = useState(1);
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const setLayout = (patch: Partial<Layout>) =>
    setLayoutState((current) => {
      const next = { ...current, ...patch };
      remember(LAYOUT_KEY, JSON.stringify(next));
      return next;
    });
  // Collapsed each time a paper opens; the labeled rail shows where it is.
  const [contentsOpen, setContentsOpen] = useState(returned?.contentsOpen ?? false);
  const [structure, setStructure] = useState<Block[][] | null>(null);
  const [outline, setOutline] = useState<OutlineEntry[] | null>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const {
    scale,
    choice: chosenScale,
    step: zoomStep,
    fit: zoomToFit,
  } = useZoom(pagesRef, {
    ready: !!doc,
    chosen: () => usualScale(spot),
    starting: () => startingScale(spot, room(), share < 1),
    inUse,
    snug: small || beside !== null,
  });
  // Citing: the Cite panel under its button, the Cite list on a selection, and the details screen.
  const [citeOpen, setCiteOpen] = useState(false);
  const [selectionCite, setSelectionCite] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const citeRef = useRef<HTMLDivElement>(null);
  const pageInput = useId();
  // The PDF's own page labels, when it has them: a journal's page numbers, or i, ii, iii.
  const [pageLabels, setPageLabels] = useState<string[] | null>(null);
  useEffect(() => {
    if (!citeOpen) return;
    const onDown = (event: PointerEvent) => {
      // The search through every citation style opens over the page, from a choice in the panel.
      if ((event.target as Element).closest(".modalBackdrop")) return;
      if (!citeRef.current?.contains(event.target as Node)) setCiteOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [citeOpen]);
  // A page to go to once the pages are on screen: where the reader left off last time, or the
  // page a figure is on after the Figures view closes.
  const [pendingPage, setPendingPage] = useState<number | null>(null);
  const pendingQuote = useRef(start.quote);
  // The exact place on that page, and whether the pages have been put there yet.
  const pendingSpot = useRef<PagePlace | null>(null);
  const placed = useRef(false);

  const [modelOpen, setModelOpen] = useState(false);

  // Again when the AI model dialog closes, as it may have been changed there.
  useEffect(() => {
    if (!modelOpen) client.aiStatus(paperId).then(setAiStatus, () => undefined);
  }, [paperId, modelOpen]);

  useEffect(() => {
    let cancelled = false;
    // The PDF opens alongside the notes and chat rather than after them. A failure is reported
    // below, unless the paper itself could not be loaded, which says more.
    const opening = openPaperPdf(paperId);
    opening.catch(() => undefined);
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
        // A note that was being written when the page was left opens again.
        const unsaved = highlightData.find((h) => readDraft(highlightDraft(h.id)) !== null);
        if (unsaved) setOpenHighlight(unsaved.id);
        setBacklinks(backlinkData);
        setChat({ messages: chatData, queue: [], failed: [], images: {} });
        // Mark it opened (In progress, for Continue reading) at the page it was left on.
        const here = !start.page && spot && !readSince(spot, paperData) ? spot : null;
        const page = Math.min(start.page ?? here?.page ?? paperData.last_page ?? 1, Math.max(1, paperData.page_count));
        pendingSpot.current = here;
        if (page > 1 || start.quote || here) setPendingPage(page);
        else placed.current = true;
        client.opened(paperId, page).then(
          (updated) => !cancelled && setPaper((current) => (current ? { ...current, reading_status: updated.reading_status } : updated)),
          () => undefined,
        );
        const loaded = await opening;
        if (!cancelled) drawFirstPage(loaded.doc, Math.min(page, loaded.doc.numPages), startingScale(spot, widthOf(share), share < 1));
        if (!cancelled) setDoc({ pdf: loaded.doc, sizes: loaded.sizes });
      })
      .catch((caught: Error) => {
        if (cancelled) return;
        setError(caught.message);
        if (!(caught instanceof ApiError) || caught.status !== 404) return;
        // Deleted since the app was closed: there is nothing to come back to.
        forgetSpot(paperId);
        if (alone) window.close();
        else if (isReturn(paperId)) onLeave();
      });
    return () => {
      cancelled = true;
      void opening.then((opened) => opened.destroy(), () => undefined);
    };
  }, [paperId, start, spot, share, alone, onLeave]);

  const loadPlaces = useCallback(() => client.paperTeams(paperId).then(setPlaces, () => undefined), [paperId]);
  useEffect(() => void loadPlaces(), [loadPlaces]);
  // Teammates may be reading along, so their notes and replies turn up while the paper is open.
  const inTeam = places.length > 0;
  const correctable = places.filter((place) => place.can_edit);
  useEffect(() => {
    if (!inTeam) return;
    const timer = setInterval(() => document.visibilityState === "visible" && void loadPlaces(), TEAM_REFRESH_MS);
    return () => clearInterval(timer);
  }, [inTeam, loadPlaces]);
  const changePlace = useCallback(
    (changed: PaperInTeam) => setPlaces((all) => all.map((p) => (p.team_paper.id === changed.team_paper.id ? changed : p))),
    [],
  );
  const sharing = useMemo<Sharing>(
    () => ({ places, onChange: changePlace, onError: (caught) => setError((caught as Error).message) }),
    [places, changePlace],
  );
  const teammatesNotes = useMemo(() => {
    // A note shared in two folders is drawn once.
    const notes = places.flatMap((place) => place.notes).filter((note) => !note.mine && (note.rects.length || note.y !== null));
    return layout.team ? [...new Map(notes.map((note) => [note.note_id, note])).values()] : [];
  }, [places, layout.team]);

  // Notes and answers added, changed or deleted meanwhile outside this page. What is being written
  // here stays as it is.
  useOnReturn(() => {
    libraryChanged();
    void loadPlaces();
    client.highlights(paperId).then(
      (saved) => setHighlights((now) => withSaved(highlights, now, saved, (id) => readDraft(highlightDraft(id)) !== null)),
      () => undefined,
    );
    client.marginNotes(paperId).then(
      (saved) => setNotes((now) => withSaved(notes, now, saved, (id) => readDraft(marginDraft(id)) !== null)),
      () => undefined,
    );
    client.chat(paperId).then(
      // Not while an answer is on its way: it is saved before this page has it.
      (saved) => setChat((now) => (now.queue.length ? now : { ...now, messages: withNew(now.messages, saved) })),
      () => undefined,
    );
  });

  // Read the text structure once the PDF is open: it feeds the outline and equation detection.
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    let stopFigures = () => {};
    void (async () => {
      void doc.pdf.getPageLabels().then(
        (labels) => !cancelled && setPageLabels(labels),
        () => undefined,
      );
      // Both take the viewer's worker, and the reader is waiting for the page.
      await afterFirstPage();
      if (cancelled) return;
      const pages = await readStructure(doc.pdf, doc.sizes).catch(() => [] as Block[][]);
      if (cancelled) return;
      setStructure(pages);
      const bookmarks = await readOutline(doc.pdf).catch(() => [] as OutlineEntry[]);
      if (!cancelled) setOutline(bookmarks.length ? bookmarks : outlineFromBlocks(pages));
      // Last, as nothing waits for it: the links light up when they are ready.
      const found = await readPaperLinks(doc.pdf, doc.sizes, pages).catch(() => null);
      if (cancelled) return;
      setLinks(found);
      const mentioned = [...new Set(found?.index.pages.flat().flatMap((link) => link.object ?? []))];
      // Then cut the figures and tables out, so the Figures view opens with its pictures there.
      stopFigures = whenIdle(() => {
        void loadTheRest();
        void import("./gallery-panel").then(({ prepareFigures }) => prepareFigures(doc.pdf, doc.sizes, pages, mentioned, () => cancelled));
      });
    })();
    return () => {
      cancelled = true;
      stopFigures();
    };
  }, [doc]);

  // The repositories the paper links to, once the pages are up: they decide whether selected text
  // can be looked for in code.
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [codeSearch, setCodeSearch] = useState("");
  const loadRepositories = useCallback(() => {
    client.repositories(paperId).then(setRepositories, () => undefined); // the paper reads as well without
  }, [paperId]);
  const settled = outline !== null;
  useEffect(() => {
    if (settled) loadRepositories();
  }, [settled, loadRepositories]);

  const reportError = useCallback((caught: unknown) => setError((caught as Error).message), []);

  const chosenNotebook = useNotebookBeside(paperId, paper?.folder_id);
  // While none is open here, one in view in another window is where things go.
  const inOtherWindow = useNotebookElsewhere();
  const allNotebooks = notebooks.use();
  const notebook = allNotebooks?.find((each) => each.id === (bookBeside ?? inOtherWindow)) ?? chosenNotebook;
  const [sent, setSent] = useState<{ notebookId: string; says: string; undo?: () => Promise<void> } | null>(null);
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(null), 8000);
    return () => clearTimeout(timer);
  }, [sent]);
  /** Opens the notebook of this paper, or asks for one. One that has its own window comes forward instead. */
  const openNotebook = async (stays = false) => {
    if (!notebooks.now()) await notebooks.refresh().catch(() => undefined);
    const id = (notebook ?? notebookNow(paperId, paper?.folder_id))?.id ?? null;
    if (id && hasWindow(notebookWindow(id))) openNotebookWindow(id);
    else onNotebook(id, stays);
  };
  const toggleNotebook = () => (bookBeside ? onCloseNotebook() : void openNotebook());
  // The one that is open is where this paper and its folder come back to.
  const openId = allNotebooks?.some((each) => each.id === bookBeside) ? bookBeside : null;
  const inFolder = paper?.folder_id;
  useEffect(() => {
    if (openId && inFolder !== undefined) rememberNotebook(openId, { paperId, folderId: inFolder });
  }, [openId, paperId, inFolder]);
  useEffect(() => (doc ? shareOpenPaper(paperId, doc.pdf) : undefined), [paperId, doc]);
  // The notebook lists every note, so it hears of the ones made here.
  const notesNow = useRef<unknown>(null);
  useEffect(() => {
    const first = !notesNow.current;
    notesNow.current = [highlights, notes];
    if (first) return;
    const timer = setTimeout(() => refreshNotes(), 400);
    return () => clearTimeout(timer);
  }, [highlights, notes]);

  const folderId = paper?.folder_id ?? null;
  /** Waits for the reader to choose a notebook, or to close the question. */
  const [choosing, setChoosing] = useState<{ done: (id: string | null) => void } | null>(null);
  /** The notebook that things from this paper go to. The reader is asked once, and none is made for them. */
  const whichNotebook = useCallback(async (): Promise<string | null> => {
    await (notebooks.now() ? undefined : notebooks.refresh());
    return notebook?.id ?? notebookNow(paperId, folderId)?.id ?? new Promise((done) => setChoosing({ done }));
  }, [notebook, paperId, folderId]);
  /**
   * Put something in the notebook. One that is beside the paper gets it where the writer is, and any
   * other at its end: the reader stays with the paper and is told where it went.
   */
  const addToNotebook = useCallback(
    async (what: Clip | Clip[], another = false) => {
      const clips = Array.isArray(what) ? what : [what];
      try {
        const id = another ? await new Promise<string | null>((done) => setChoosing({ done })) : await whichNotebook();
        if (!id || !clips.length) return;
        if (id !== bookBeside) {
          const says = `Added${clips.length > 1 ? ` ${clips.length} notes` : ""} to ${notebooks.now()?.find((each) => each.id === id)?.title || "your untitled notebook"}`;
          if (await sendClipElsewhere(id, clips[0])) {
            for (const clip of clips.slice(1)) await sendClipElsewhere(id, clip);
            return setSent({ notebookId: id, says });
          }
          const added = await addToEnd(id, clips, libraryPapers.now() ?? []);
          if (added) {
            rememberNotebook(id, { paperId });
            refreshUses();
            return setSent({ notebookId: id, says, undo: added.undo });
          }
        }
        rememberNotebook(id, { paperId });
        clips.forEach(sendClip);
        onNotebook(id, true);
      } catch (caught) {
        reportError(caught);
      }
    },
    [whichNotebook, bookBeside, onNotebook, paperId, reportError],
  );
  const clipOf = useCallback(
    (note: Highlight | MarginNote): Clip => {
      const margin = "text" in note;
      return noteClip({ quote: "", color: null, ...note, paper_id: paperId, kind: margin ? "margin" : "highlight", text: margin ? note.text : note.note } as unknown as ReaderNote, workOf(paper));
    },
    [paper, paperId],
  );
  /** Saves a margin note, and puts it in the notebook too when that is asked for. */
  const createNote = async (page: number, y: number, text: string, tags: string[], toNotebook = false) => {
    try {
      const created = await client.createMarginNote(paperId, { page_number: page, y, text, tags });
      setNotes((all) => [...all, created]);
      if (toNotebook) void addToNotebook(clipOf(created));
    } catch (caught) {
      reportError(caught);
      throw caught;
    }
  };
  /** A note from the panel stands beside what the reader is looking at. */
  const noteInView = (text: string, toNotebook: boolean) => {
    const view = pagesRef.current?.getBoundingClientRect();
    const row = pagesRef.current?.querySelector<HTMLElement>(`[data-page="${currentPage}"]`);
    const y = view && row ? (view.top + view.height * 0.12 - row.getBoundingClientRect().top) / pageHeight(row) : 0;
    return createNote(currentPage, Math.min(0.98, Math.max(0, y)), text, [], toNotebook);
  };
  const addObject = (object: PaperObject) => {
    setPreview(null);
    void figureOf(paperId, object, workOf(paper), doc?.pdf).then((figure) => {
      if (figure) return addToNotebook({ type: "figure", ...figure });
      throw new Error(`${object.label} couldn’t be cut out of the PDF. Snip it on its page instead.`);
    }).catch(reportError);
  };
  const uses = useNotebookUses(paperId);
  const noteTools = useMemo<NoteTools>(
    () => ({
      notebookId: notebook?.id ?? null,
      notebookTitle: notebook?.title ?? "",
      onError: reportError,
      folderId,
      onTags: ({ id, kind }, tags) => {
        if (kind === "margin") setNotes((all) => all.map((note) => (note.id === id ? { ...note, tags } : note)));
        else setHighlights((all) => all.map((each) => (each.id === id ? { ...each, tags } : each)));
      },
      usesOf: ({ id, kind }) => {
        const found = kind === "margin" ? notes.find((note) => note.id === id) : highlights.find((each) => each.id === id);
        return found ? usesOfNote(uses, { id, page: found.page_number, quote: "quote" in found ? found.quote : "" }) : [];
      },
      onUse: (use) => {
        onNotebook(use.notebook_id, false);
        goToUse({ notebookId: use.notebook_id, paperId, use });
      },
      onAdd: ({ id, kind }) => {
        const found = kind === "margin" ? notes.find((note) => note.id === id) : highlights.find((each) => each.id === id);
        if (!found) return;
        void addToNotebook(clipOf(found));
      },
    }),
    [notebook, highlights, notes, paperId, uses, onNotebook, addToNotebook, clipOf, folderId, reportError],
  );
  /** Several notes at once, in the order of the pages. Those the notebook has already are left out. */
  const addNotes = (chosen: Array<Highlight | MarginNote>) => {
    const fresh = chosen.filter((note) => !usesOfNote(uses, { id: note.id, page: note.page_number, quote: "quote" in note ? note.quote : "" }).some((use) => use.notebook_id === notebook?.id));
    if (fresh.length) void addToNotebook(fresh.map(clipOf));
    else if (notebook) setSent({ notebookId: notebook.id, says: `All of them are in ${notebook.title || "your untitled notebook"} already` });
  };
  /** The selected words with their place in the paper, for a drag, a copy or the notebook. */
  const passageOf = (segments: PageSegment[], text: string): Clip => ({
    type: "passage",
    paperId,
    page: segments[0].page,
    pageEnd: segments.length > 1 ? segments[segments.length - 1].page : null,
    quote: text,
    color: null,
    noteId: null,
    noteKind: null,
    work: workOf(paper),
  });
  function carrySelection(data: DataTransfer | null): boolean {
    const chosen = window.getSelection();
    const read = data && chosen && pagesRef.current && readPageSelection(chosen, pagesRef.current);
    if (!read) return false;
    writeClip(data, passageOf(read.segments, read.text), read.text);
    return true;
  }
  /** Open the panel to ask, or to find the paper's own sentences. */
  const openAsk = useCallback((where: "ask" | "find") => {
    setTab(where);
    setCitation(null);
    setPanelOpen(true);
  }, [setPanelOpen]);

  function setLevelEverywhere(next: Level) {
    setLevel(next);
    remember("intuitread.level", next);
  }

  function setStatus(status: ReadingStatus) {
    client.updatePaper(paperId, { reading_status: status }).then(
      (updated) => setPaper((current) => (current ? { ...current, reading_status: updated.reading_status } : updated)),
      reportError,
    );
  }

  // Remember the page the reader is on, a moment after they stop scrolling.
  useEffect(() => {
    if (!doc) return;
    const timer = setTimeout(() => void client.opened(paperId, currentPage).catch(() => undefined), 1500);
    return () => clearTimeout(timer);
  }, [paperId, currentPage, doc]);

  const returnTo = useCallback((place: { page: number; fraction: number }) => {
    const container = pagesRef.current;
    const row = container?.querySelector<HTMLElement>(`[data-page="${place.page}"]`);
    if (container && row) {
      const top = row.getBoundingClientRect().top - container.getBoundingClientRect().top + place.fraction * pageHeight(row);
      container.scrollBy({ top, behavior: "instant" });
    }
    setCameFrom(null);
    setFlash(null);
  }, []);

  useEffect(() => {
    if (!doc || !pendingPage || figuresOpen) return;
    const frame = requestAnimationFrame(() => {
      jumpTo(pendingPage, false);
      if (pendingSpot.current) {
        returnTo(pendingSpot.current);
        if (pagesRef.current) pagesRef.current.scrollLeft = pendingSpot.current.left;
        pendingSpot.current = null;
      }
      placed.current = true;
      if (pendingQuote.current) setFlash({ page: pendingPage, quote: pendingQuote.current, key: Date.now() });
      changeAddress(AT_NO_PLACE);
      pendingQuote.current = null;
      setPendingPage(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [doc, pendingPage, figuresOpen, returnTo]);

  // Everything about how the paper is open is kept as it changes, so that not even a crash loses it.
  const lastSpot = useRef<PagePlace>(spot ?? { page: 1, fraction: 0, left: 0 });
  const folds = useRef<Record<string, boolean>>({});
  const unsent = useRef(spot?.question ?? "");
  const keepTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepNow = useRef(() => {});
  useEffect(() => {
    keepNow.current = () => {
      clearTimeout(keepTimer.current);
      keepTimer.current = undefined;
      if (!doc) return;
      const container = pagesRef.current;
      // Not while the pages are hidden behind the figures, or still on their way to the place.
      if (container?.offsetHeight && placed.current) {
        const top = container.getBoundingClientRect().top;
        const rows = [...container.querySelectorAll<HTMLElement>("[data-page]")];
        const row = rows.find((each) => each.getBoundingClientRect().bottom > top) ?? rows.at(-1);
        if (row) {
          const fraction = (top - row.getBoundingClientRect().top) / pageHeight(row);
          lastSpot.current = { page: Number(row.dataset.page), fraction, left: container.scrollLeft };
        }
      }
      keepSpot(paperId, {
        ...lastSpot.current,
        at: Date.now(),
        scale: chosenScale(),
        narrow: tight,
        panelOpen,
        panelHidden,
        tab,
        contentsOpen,
        figuresOpen,
        folds: folds.current,
        question: unsent.current,
      });
    };
  });
  const keepSoon = useCallback(() => {
    keepTimer.current ??= setTimeout(() => keepNow.current(), 300);
  }, []);
  useEffect(keepSoon, [keepSoon, doc, scale, panelOpen, panelHidden, tab, contentsOpen, figuresOpen]);
  useLayoutEffect(() => {
    const keep = () => keepNow.current();
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      keep();
      clearTimeout(keepTimer.current);
      leftPlace();
    };
  }, []);
  const keepFolds = useCallback(
    (states: Record<string, boolean>) => {
      folds.current = states;
      keepSoon();
    },
    [keepSoon],
  );
  const getUnsent = useCallback(() => unsent.current, []);
  const keepUnsent = useCallback(
    (question: string) => {
      unsent.current = question;
      keepSoon();
    },
    [keepSoon],
  );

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
      dropDraft(highlightDraft(highlight.id));
      setHighlights((all) => all.filter((h) => h.id !== highlight.id));
      offerUndo("Highlight deleted.", async () => {
        const { page_number, rects, quote, note, color, tags } = highlight;
        const restored = await client.createHighlight(paperId, { page_number, rects, quote, note, color, tags });
        setHighlights((all) => [...all, restored]);
      });
    }, reportError);
  }

  function updateHighlightNote(highlight: Highlight, note: string) {
    client.updateHighlight(highlight.id, { note }).then(
      (updated) => {
        dropDraft(highlightDraft(updated.id));
        setHighlights((all) => all.map((h) => (h.id === updated.id ? updated : h)));
      },
      reportError,
    );
  }

  function updateNote(note: MarginNote, text: string) {
    client.updateMarginNote(note.id, { text }).then(
      (updated) => {
        dropDraft(marginDraft(updated.id));
        setNotes((all) => all.map((n) => (n.id === updated.id ? updated : n)));
      },
      reportError,
    );
  }

  function deleteNote(note: MarginNote) {
    client.deleteMarginNote(note.id).then(() => {
      dropDraft(marginDraft(note.id));
      setNotes((all) => all.filter((n) => n.id !== note.id));
      offerUndo("Note deleted.", async () => {
        const restored = await client.createMarginNote(paperId, {
          page_number: note.page_number,
          y: note.y,
          text: note.text,
          tags: note.tags,
        });
        setNotes((all) => [...all, restored]);
      });
    }, reportError);
  }

  // Explanations and questions go to one chat, which the backend also keeps as the paper's
  // Markdown memory file. They run one at a time, in order: anything sent while an answer is on
  // its way waits in a queue that the chat shows, and can be cancelled until it starts.
  const jobs = useRef<Array<{ id: string; run: () => Promise<void> }>>([]);
  // Those that got no answer, to be tried again.
  const failedJobs = useRef(new Map<string, () => Promise<void>>());
  const draining = useRef(false);
  const nextId = useRef(0);
  const [liveAnswer] = useState(() => new LiveAnswerStore());

  const drain = useCallback(async () => {
    if (draining.current) return;
    draining.current = true;
    while (jobs.current.length) {
      const job = jobs.current[0];
      try {
        await job.run();
      } catch (caught) {
        failedJobs.current.set(job.id, job.run);
        const reason = (caught as Error).message;
        setChat((current) => {
          const turn = current.queue.find((each) => each.id === job.id);
          return turn ? { ...current, failed: [...current.failed, { ...turn, reason }] } : current;
        });
      }
      jobs.current.shift();
      setChat((current) => ({ ...current, queue: current.queue.filter((turn) => turn.id !== job.id) }));
    }
    draining.current = false;
  }, []);

  const enqueue = useCallback(
    (
      turn: PendingTurn,
      run: (onText: (text: string) => void, onStep: (doing: string) => void) => Promise<void>,
    ) => {
      const id = `q${++nextId.current}`;
      jobs.current.push({
        id,
        run: () =>
          run(
            (text) => liveAnswer.set({ id, text }),
            (doing) => liveAnswer.set({ id, text: "", doing }),
          ),
      });
      setChat((current) => ({ ...current, queue: [...current.queue, { ...turn, id }] }));
      void drain();
    },
    [drain, liveAnswer],
  );

  function dropFailed(id: string) {
    failedJobs.current.delete(id);
    setChat((current) => ({ ...current, failed: current.failed.filter((turn) => turn.id !== id) }));
  }

  function retryFailed(id: string) {
    const run = failedJobs.current.get(id);
    if (!run) return;
    failedJobs.current.delete(id);
    jobs.current.push({ id, run });
    setChat((current) => ({
      ...current,
      queue: [...current.queue, ...current.failed.filter((turn): turn is FailedTurn => turn.id === id)],
      failed: current.failed.filter((turn) => turn.id !== id),
    }));
    void drain();
  }

  function cancelQueued(id: string) {
    // The first job is already on its way to the server; only waiting ones can be cancelled.
    if (jobs.current[0]?.id === id) return;
    jobs.current = jobs.current.filter((job) => job.id !== id);
    setChat((current) => ({ ...current, queue: current.queue.filter((turn) => turn.id !== id) }));
  }

  const runExplain = useCallback(
    (job: ExplainJob, body: Omit<Parameters<typeof client.explain>[1], "level" | "save_to_chat" | "label">) => {
      openAsk("ask");
      setPanelOpen(true);
      const turn: PendingTurn = {
        kind: "explain",
        text: job.source ?? "",
        label: job.label,
        page: job.page,
        image: job.image,
        question: job.question,
      };
      enqueue(turn, async (onText) => {
        const result = await client.explain(paperId, { ...body, level, save_to_chat: true, label: job.label }, onText);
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
    [paperId, level, enqueue, openAsk, setPanelOpen],
  );

  function ask(question: string, options: AskOptions = {}) {
    // An earlier question asked again keeps its own passage, and leaves alone the one waiting to be asked about.
    const focus = options.fresh ? (options.focus ? { text: options.focus, image: undefined } : null) : attached;
    if (!options.fresh) setAttached(null);
    if (focus?.image) {
      // A question about a snipped picture goes with the picture, so the model can see it.
      runExplain(
        { label: focus.label ?? "Snipped region", image: focus.image, source: focus.text, page: focus.page, question },
        { target: "snip", image_base64: focus.image, text: focus.text || undefined, page_number: focus.page, question, hard: options.hard || undefined },
      );
      return;
    }
    const files = options.attachments ?? [];
    enqueue({ kind: "chat", text: question, focus: focus?.text, attachments: files.map((f) => f.name) }, async (onText, onStep) => {
      const added: ChatMessage[] = await client.ask(
        paperId,
        {
          question,
          level,
          focus_text: focus?.text,
          outside: options.outside || undefined,
          hard: options.hard || undefined,
          fresh: options.fresh || undefined,
          attachments: files.length ? files : undefined,
        },
        onText,
        onStep,
      );
      setChat((current) => ({ ...current, messages: [...current.messages, ...added] }));
      if (added.some((message) => message.extra.changes?.done.length)) libraryChanged();
    });
  }

  /** Papers were moved or marked, perhaps this one: by the AI, by an undo, or in another window. */
  function libraryChanged() {
    void refreshPaperTitles();
    client.paper(paperId).then(
      // The reader may be in the middle of writing their summary.
      (found) => setPaper((current) => (current ? { ...found, summary: current.summary } : found)),
      () => undefined,
    );
  }

  function changesUndone(id: string, changes: ChangesMade) {
    setChat((current) => ({
      ...current,
      messages: current.messages.map((m) => (m.id === id ? { ...m, extra: { ...m.extra, changes } } : m)),
    }));
    libraryChanged();
  }

  // A paper opened right after its upload gets its authors, year and venue once they are found.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let detailsPending = false;
    const check = () =>
      client.prep(paperId).then(
        (status) => {
          if (cancelled) return;
          if (detailsPending && !status.details_pending) {
            client.paper(paperId).then(
              // Keep what the reader may be changing on this page.
              (found) =>
                !cancelled &&
                setPaper((current) => ({
                  ...found,
                  summary: current?.summary ?? found.summary,
                  reading_status: current?.reading_status ?? found.reading_status,
                })),
              () => undefined,
            );
          }
          detailsPending = status.details_pending;
          if (detailsPending) timer = setTimeout(check, 1500);
        },
        () => undefined,
      );
    void check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [paperId]);

  // While someone is reading, the server is told so every minute. It uses the paper once more
  // shortly before the model would forget it, so the next question is still quick and cheap.
  useEffect(() => (inUse ? keepWhileReading(() => void client.keepReady(paperId).catch(() => undefined)) : undefined), [paperId, inUse]);

  const dropCite = (question: string) => setCiteFailed((all) => all.filter((each) => each.question !== question));

  // Cite searches run side by side with the chat: they are quick and read nothing but the paper.
  function cite(question: string, fresh = false) {
    const id = (lastFind.current += 1);
    setCiting((current) => [...current, { id, question, quotes: [] }]);
    client
      .cite(paperId, question, fresh, (quotes) => setCiting((current) => current.map((each) => (each.id === id ? { ...each, quotes } : each))))
      .then(
        (added) => setChat((current) => ({ ...current, messages: [...current.messages, ...added] })),
        (caught: Error) => {
          dropCite(question);
          setCiteFailed((all) => [...all, { question, reason: caught.message }]);
        },
      )
      .finally(() => setCiting((current) => current.filter((each) => each.id !== id)));
  }

  // Open a Cite answer in the chat: its sentences become the passage the next question (or
  // Explain) is about, and the search itself is already in the shared memory.
  function followUp(question: string, citations: Citation[]) {
    const text = citations.map((c) => `"${c.quote}" (p. ${c.page_number})`).join("\n");
    setAttached({ text, page: citations[0]?.page_number ?? currentPage, label: `Found: ${question}` });
    openAsk("ask");
    setPanelOpen(true);
    setTimeout(() => root.current?.querySelector<HTMLTextAreaElement>(".askForm textarea")?.focus(), 0);
  }

  function explainSnip(snip: { page: number; image: string; text: string; label: string }) {
    runExplain(
      { label: snip.label, image: snip.image, source: snip.text || undefined, page: snip.page },
      { target: "snip", image_base64: snip.image, text: snip.text || undefined, page_number: snip.page },
    );
  }

  /** Put a snip in the chat box, so the reader can write their own question about it. */
  function attachSnip(snip: { page: number; image: string; text: string; label: string }) {
    setAttached({ text: snip.text, page: snip.page, image: snip.image, label: snip.label });
    openAsk("ask");
    setPanelOpen(true);
    setTimeout(() => root.current?.querySelector<HTMLTextAreaElement>(".askForm textarea")?.focus(), 0);
  }

  function explainText(text: string, page: number, label = "Selection") {
    runExplain(
      { label, page, source: text },
      { target: "selection", text, page_number: page },
    );
  }

  const selectionTop = selection && inUse && mode === "select" && !figuresOpen ? barTop(selection.place) : null;
  /** The selected text while its bar is on screen: its keys do nothing to text that is out of sight. */
  const selectionShown = selection && selectionTop !== null ? { ...selection, anchor: { x: selection.place.x, y: selectionTop } } : null;

  function explainSelection({ text, segments }: PendingSelection) {
    setSelection(null);
    explainText(text, segments[0].page);
  }

  function selectionToNotebook({ segments, text }: PendingSelection) {
    const clip = passageOf(segments, text);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    void addToNotebook(clip);
  }

  /** Back to the page the reader was on when the figures close. */
  function toggleFigures() {
    if (figuresOpen) setPendingPage(currentPage);
    setFiguresOpen(!figuresOpen);
  }

  const togglePanel = () => setPanelOpen(!panelOpen);

  function turnPage(by: 1 | -1) {
    const page = currentPage + by;
    if (doc && !figuresOpen && page >= 1 && page <= doc.sizes.length) jumpTo(page, false);
  }

  const shortcuts: Record<ShortcutId, () => void> = {
    explain: () => selectionShown && explainSelection(selectionShown),
    highlight: () => selectionShown && void addHighlight("yellow", false),
    note: () => {
      if (selectionShown) return void addHighlight("yellow", true);
      if (figuresOpen) return;
      if (!layout.margin) setLayout({ margin: true });
      setNoteStart(currentPage);
    },
    citeText: () => selectionShown && setSelectionCite((open) => !open),
    keepText: () => selectionShown && selectionToNotebook(selectionShown),
    select: () => setMode("select"),
    snip: () => setMode("snip"),
    next: () => turnPage(1),
    previous: () => turnPage(-1),
    find: () => openAsk("find"),
    cite: () => setCiteOpen((open) => !open),
    outline: () => setContentsOpen((open) => !open),
    figures: toggleFigures,
    margin: () => setLayout({ margin: !layout.margin }),
    notebook: toggleNotebook,
    panel: togglePanel,
    shortcuts: () => setShortcutsOpen(true),
  };
  const pressed = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    pressed.current = (event) => {
      if (!inUse) return;
      if (event.key === "Escape" && !isTyping(event.target)) {
        setMode("select");
        setSelection(null);
        setCiteOpen(false);
        // Changing the mode takes away the snip menu's own listener before it hears of the key.
        setSnipChoice(null);
      }
      // The browser finds only in the pages that are drawn. Pressed again in the box, it is the browser's.
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f" && !isTyping(event.target)) {
        event.preventDefault();
        return openAsk("find");
      }
      const id = shortcutOf(event);
      if (!id) return;
      event.preventDefault();
      shortcuts[id]();
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => pressed.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Alt+Left goes back after a citation, as it does in a PDF viewer or a browser.
  useEffect(() => {
    if (!cameFrom || !inUse) return;
    function onKey(event: KeyboardEvent) {
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        returnTo(cameFrom!);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cameFrom, inUse, returnTo]);

  function captureSelection() {
    if (mode !== "select" || !pagesRef.current) return;
    const current = window.getSelection();
    if (current) snapToWords(current, pagesRef.current);
    const read = current && readPageSelection(current, pagesRef.current);
    if (!read) {
      if (!current || current.isCollapsed) setSelection(null);
      return;
    }
    const { top, bottom } = pagesRef.current.getBoundingClientRect();
    setSelectionCite(false);
    setSelection({
      segments: read.segments,
      text: read.text,
      place: {
        x: read.end.left + read.end.width / 2,
        top: read.top,
        bottom: read.bottom,
        end: { top: read.end.top, bottom: read.end.bottom },
        view: { top, bottom },
      },
    });
  }
  // A drag that starts on the pages can be let go anywhere, also over a panel or outside the window.
  const dragging = useRef(false);
  const letGo = useRef(captureSelection);
  useEffect(() => {
    letGo.current = captureSelection;
  });
  useEffect(() => {
    const onUp = () => {
      if (dragging.current) setTimeout(() => letGo.current(), 0);
      dragging.current = false;
    };
    window.addEventListener("mouseup", onUp, true);
    return () => window.removeEventListener("mouseup", onUp, true);
  }, []);

  async function addHighlight(color: HighlightColor, withNote: boolean) {
    if (!selection) return;
    const pending = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    // A selection that runs onto the next page becomes one highlight per page.
    const created: Highlight[] = [];
    try {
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
      if (withNote && created[0]) setOpenHighlight(created[0].id);
    } catch (caught) {
      reportError(caught);
    }
    // Also those made before one failed: they are saved.
    setHighlights((current) => [...current, ...created]);
  }

  function jumpTo(page: number, smooth = true, quote?: string, pageEnd?: number | null) {
    const element = pagesRef.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    element?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    // A newer jump wins: an earlier citation must not scroll back once its page re-renders.
    setFlash(quote && smooth ? { page, pageEnd, quote, key: Date.now() } : null);
    if (!smooth) return;
    setPulsePage(page);
    setTimeout(() => setPulsePage(null), 1500);
  }

  /**
   * Put a place on a page near the top of the view, and make sure it stays there. A smooth scroll
   * still under way when a link is clicked can carry the view past the place, onto the next page,
   * so the position is checked for a moment and put right, until the reader scrolls or clicks.
   */
  const stopHolding = useRef<(() => void) | null>(null);
  function holdPlace(row: HTMLElement, fraction: number) {
    stopHolding.current?.();
    const container = pagesRef.current;
    if (!container) return;
    const place = () => {
      const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top + fraction * pageHeight(row) - 140;
      const before = container.scrollTop;
      if (Math.abs(offset) > 1) container.scrollTo({ top: Math.max(0, before + offset), behavior: "instant" });
    };
    place();
    const until = performance.now() + 700;
    let frame = requestAnimationFrame(function check() {
      place();
      if (performance.now() < until) frame = requestAnimationFrame(check);
      else stop();
    });
    const events = ["wheel", "pointerdown", "keydown", "touchmove"] as const;
    const stop = () => {
      cancelAnimationFrame(frame);
      for (const name of events) window.removeEventListener(name, stop, true);
      stopHolding.current = null;
    };
    for (const name of events) window.addEventListener(name, stop, { capture: true, passive: true });
    stopHolding.current = stop;
  }
  useEffect(() => () => stopHolding.current?.(), []);

  const markCitations = useCallback(async () => {
    if (!links) return;
    const entries = await citedEntries(links);
    const texts = [...new Set(entries.values())];
    if (!texts.length) return;
    const answers = await client.knownReferences(paperId, texts).catch(() => null); // the paper reads as well without
    if (!answers) return;
    const byText = new Map(texts.map((text, index) => [text, answers[index]]));
    setKnown(new Map([...entries].map(([link, text]) => [link, byText.get(text)!])));
  }, [links, paperId]);
  useEffect(() => {
    setKnown(new Map());
    return whenIdle(() => void markCitations());
  }, [markCitations]);

  /** Show what the cited paper says itself, beside the sentence that cites it. */
  async function checkCitation(link: PageLink, pageNumber: number) {
    const size = doc?.sizes[pageNumber - 1];
    if (!links || !size) return;
    const [target, lines] = await Promise.all([links.target(link), links.lines(pageNumber)]);
    const place = citationContext(lines, link, size);
    if (!target?.text) return;
    openAsk("ask");
    setCitation({ paperId, reference: target.text.slice(0, 3000), ...(place ?? { context: target.text, at: 0 }) });
  }

  /** Follow a link in the paper: to its reference entry, to another place, or out to the web. */
  async function followLink(link: PageLink, page: number) {
    if (link.url) {
      window.open(link.url, "_blank", "noopener,noreferrer");
      return;
    }
    const container = pagesRef.current;
    const target = await links?.target(link);
    if (!target || !container) return;
    goTo(target);
    setFollowed(target.text ? { link, page } : null);
  }

  function goTo(target: LinkTarget) {
    const container = pagesRef.current;
    if (!container || !doc) return;
    const row = container.querySelector<HTMLElement>(`[data-page="${target.page}"]`);
    const size = doc.sizes[target.page - 1];
    if (!row || !size) return;
    // Keep the first place the reader left, so a chain of links still leads back to the reading.
    const left = container.querySelector<HTMLElement>(`[data-page="${currentPage}"]`);
    // As a part of its page, so that it is still right after zooming.
    const fraction = left ? (container.getBoundingClientRect().top - left.getBoundingClientRect().top) / pageHeight(left) : 0;
    setCameFrom((current) => current ?? { page: currentPage, fraction });
    holdPlace(row, target.top / size.height);
    const box = target.box && {
      x: (target.box.left - 3) / size.width,
      y: (target.box.top - 2) / size.height,
      w: (target.box.right - target.box.left + 6) / size.width,
      h: (target.box.bottom - target.box.top + 4) / size.height,
    };
    setFlash(box ? { page: target.page, box, key: Date.now() } : null);
  }

  // The paper is brought to the passages that citations beside it, and links in other windows, name.
  const showPlace = useRef<(place: Place) => void>(() => {});
  useEffect(() => {
    showPlace.current = ({ page, quote }) => {
      if (!page) return;
      if (!doc || figuresOpen) {
        pendingQuote.current = quote;
        setFiguresOpen(false);
        setPendingPage(page);
      } else jumpTo(Math.min(page, doc.sizes.length), true, quote ?? undefined);
    };
  });
  useEffect(() => {
    const onShow = (place: Place) => showPlace.current(place);
    return alone ? beWindow(paperWindow(paperId), onShow) : beReading(paperId, onShow);
  }, [alone, paperId]);
  const shownPlace = useRef(arrival);
  useEffect(() => {
    if (shownPlace.current === arrival) return;
    shownPlace.current = arrival;
    showPlace.current(arrival);
    changeAddress(AT_NO_PLACE);
  }, [arrival]);

  const title = paper?.title;
  useEffect(() => (title ? onTitle(title) : undefined), [title, onTitle]);

  /** Move the paper to its own window, which leaves this one free for something else. */
  function popOut() {
    keepNow.current(); // it opens there as it is here
    if (!openPaperWindow(paperId)) return setError(BLOCKED);
    // An answer on its way is shown here once it is written.
    if (!chat.queue.length && !citing.length) onLeave();
  }

  /** Leave the preview up for a moment, so the pointer can get from the words to it. */
  function closePreviewSoon() {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    // Checked when the time is up: a quick pointer reaches the preview before the words are left.
    previewTimer.current = setTimeout(() => !overPreview.current && setPreview(null), 250);
  }
  function keepPreview() {
    if (previewTimer.current) clearTimeout(previewTimer.current);
  }

  /** The pointer rests on words that name something: show it, or point it out if it is in view. */
  function showObject(object: PaperObject | null, words?: DOMRect) {
    if (!object || !words) {
      setOutlined(null);
      closePreviewSoon();
      return;
    }
    keepPreview();
    overPreview.current = false;
    const container = pagesRef.current?.getBoundingClientRect();
    const page = pagesRef.current?.querySelector(`[data-page="${object.page}"] .pdfPage`)?.getBoundingClientRect();
    const size = doc?.sizes[object.page - 1];
    let inView = false;
    if (container && page && size) {
      const top = page.top + (object.region.top / size.height) * page.height;
      const bottom = page.top + (object.region.bottom / size.height) * page.height;
      const seen = Math.min(bottom, container.bottom) - Math.max(top, container.top);
      inView = seen >= (bottom - top) * 0.8; // a tall figure is better looked at there than in a small copy
    }
    setOutlined(inView ? object : null);
    setPreview(inView ? null : { object, anchor: words });
  }

  const objectActions = {
    onNotebook: addObject,
    onExplain: (object: PaperObject, image: string) => {
      setPreview(null);
      explainSnip({ page: object.page, image, text: object.caption, label: object.label });
    },
    onAsk: (object: PaperObject, image: string) => {
      setPreview(null);
      attachSnip({ page: object.page, image, text: object.caption, label: object.label });
    },
    onGo: (object: PaperObject) => {
      setPreview(null);
      goTo({ page: object.page, top: object.region.top, box: object.region, object });
    },
  };

  function keepOpen(object: PaperObject) {
    setPreview(null);
    setKept(object);
    setPanelOpen(true);
  }

  function goBack() {
    if (!cameFrom) return;
    returnTo(cameFrom);
  }

  const saveSummary = useCallback(
    (summary: string, over: string[], retrying = false) => {
      return client.updatePaper(paperId, { summary, summary_over: over }).then(
        () => {
          // Only now: until then the panel has it from what is kept in the browser.
          setPaper((current) => (current ? { ...current, summary } : current));
          setError((current) => (current?.startsWith(SUMMARY_NOT_SAVED) ? null : current));
          return "saved" as const;
        },
        async (caught: Error) => {
          if (caught instanceof ApiError && caught.status === 409) {
            const now = await client.paper(paperId).catch(() => null);
            if (now) return { theirs: now.summary };
          }
          // Said once, not at every try.
          if (!retrying) setError(`${SUMMARY_NOT_SAVED} ${caught.message}`);
          return "failed" as const;
        },
      );
    },
    [paperId],
  );

  if (error && !paper) {
    return (
      <div className="readerError">
        <p className="error" role="alert">{error}</p>
        <button className="button" onClick={() => window.location.reload()}>
          Try again
        </button>
        <Link href={arrival.back}>Back to the library</Link>
      </div>
    );
  }
  if (!paper) return <p className="status loadingPage">Opening paper…</p>;

  const railHidden = panelHidden && !panelShown;

  const ownModel = aiStatus && ownModelNotice(aiStatus);

  // With less room, more of what can be done with a selection goes into the menu at the end of its bar.
  const roomy = !!selection && window.innerWidth >= 560;
  const notebookHint = `Put it in ${notebook ? notebook.title || "your untitled notebook" : "a notebook"} with a link to this sentence`;
  const selectionLocator =
    selection &&
    pageLocator(
      selection.segments.map((segment) => segment.page),
      { labels: pageLabels, pageRange: paper.page_range, pageCount: paper.page_count },
    );

  return (
    <div className={`reader ${roomClass}`} ref={setRoot}>
      <div className="readerBar">
        {lead}
        <div className="readerHeading">
          <FolderTrail folderId={paper.folder_id} places={places} />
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
                if (event.key === "Enter" && !isComposing(event)) event.currentTarget.blur();
                if (event.key === "Escape") setEditingTitle(false);
              }}
            />
          ) : (
            <h1 className="readerTitle" title="Click to rename" onClick={() => setEditingTitle(true)}>
              <MathText text={paper.title} />
            </h1>
          )}
        </div>
        <div className="modeSwitch" role="radiogroup" aria-label="Reading tool" data-tour="reading-tools">
          {(
            [
              ["select", "Select", "V", Cursor, "Select (V): drag across sentences, even onto the next page"],
              ["snip", "Snip", "S", Crop, "Snip (S): drag a box around an equation, figure or table"],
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
        {doc && (
          <div className="pageNav">
            <button
              className="iconButton small"
              onClick={() => turnPage(-1)}
              disabled={currentPage <= 1}
              aria-label="Previous page"
              title={withKey("Previous page", "previous")}
            >
              <ChevronLeft />
            </button>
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
              <label className="visuallyHidden" htmlFor={pageInput}>
                Go to page
              </label>
              <input id={pageInput} name="page" key={currentPage} defaultValue={currentPage} inputMode="numeric" />
              <span>/ {doc.sizes.length}</span>
            </form>
            <button
              className="iconButton small"
              onClick={() => turnPage(1)}
              disabled={currentPage >= doc.sizes.length}
              aria-label="Next page"
              title={withKey("Next page", "next")}
            >
              <ChevronRight />
            </button>
          </div>
        )}
        <div className="zoom" aria-label="Zoom">
          <button
            className="iconButton small"
            onClick={() => zoomStep(-1)}
            aria-label="Zoom out"
            title="Zoom out (Ctrl or ⌘ and −, or pinch on the page)"
            disabled={scale <= MIN_ZOOM}
          >
            <Minus />
          </button>
          <button className="zoomLevel" onClick={zoomToFit} title="Fit the page to the window (Ctrl or ⌘ and 0)">
            {Math.round(scale * 100)}%
          </button>
          <button
            className="iconButton small"
            onClick={() => zoomStep(1)}
            aria-label="Zoom in"
            title="Zoom in (Ctrl or ⌘ and +, or pinch on the page)"
            disabled={scale >= MAX_ZOOM}
          >
            <Plus />
          </button>
        </div>
        <CreditMeter compact />
        <span className="barDivider" aria-hidden />
        <button
          className={`barButton findButton ${panelOpen && tab === "find" ? "on" : ""}`}
          aria-pressed={panelOpen && tab === "find"}
          onClick={() => (panelOpen && tab === "find" ? setPanelOpen(false) : openAsk("find"))}
          title={withKey("Find a word, or the sentences that answer a question", "find")}
        >
          <Search />
          <span>Find</span>
        </button>
        <div className="citeRoot" ref={citeRef} data-tour="cite">
          <button
            className={`barButton ${citeOpen ? "on" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={citeOpen}
            onClick={() => setCiteOpen((open) => !open)}
            title={withKey("Cite this paper", "cite")}
          >
            <QuoteIcon />
            <span>Cite</span>
          </button>
          {citeOpen && (
            <div className="citePopover" role="dialog" aria-label="Cite this paper">
              <h2>Cite this paper</h2>
              <CiteTools
                paper={paper}
                onEdit={() => {
                  setCiteOpen(false);
                  setDetailsOpen(true);
                }}
              />
            </div>
          )}
        </div>
        <button
          className={`barButton ${figuresOpen ? "on" : ""}`}
          aria-pressed={figuresOpen}
          onClick={toggleFigures}
          title={withKey("Every figure and table in the paper", "figures")}
        >
          <GridIcon />
          <span>Figures</span>
        </button>
        <div className="splitButton">
          <button
            className={`barButton ${bookBeside ? "on" : ""}`}
            data-tour="notebook"
            aria-pressed={!!bookBeside}
            onClick={toggleNotebook}
            // Text or a note can be dragged here while the notebook is closed.
            onDragEnter={() => bookBeside || void openNotebook(true)}
            title={withKey(bookBeside ? "Close the notebook" : notebook ? `Open “${notebook.title || "Untitled notebook"}” beside the paper` : "Write beside the paper", "notebook")}
          >
            <NotebookIcon />
            <span>Notebook</span>
          </button>
          <NotebookPicker
            folderId={folderId}
            current={notebook?.id}
            label="Choose another notebook"
            className="iconButton small"
            align="end"
            onChoose={(id) => {
              rememberNotebook(id, { paperId, folderId });
              if (hasWindow(notebookWindow(id))) openNotebookWindow(id);
              else onNotebook(id, false);
            }}
            onError={reportError}
          />
        </div>
        <button
          className={`barButton marginToggle ${layout.margin ? "on" : ""}`}
          aria-pressed={layout.margin}
          onClick={() => setLayout({ margin: !layout.margin })}
          title={withKey(layout.margin ? "Hide margin notes" : "Show margin notes", "margin")}
        >
          <MarginIcon />
          <span>Margin notes</span>
        </button>
        <Menu
          label="More"
          buttonClassName="iconButton"
          button={<More />}
          align="end"
          items={[
            ...(alone ? [] : [{ label: "Open something beside this", hint: "Another paper, or a notebook", icon: <Columns />, onSelect: onBeside }]),
            ...(!alone && canOpenWindows() ? [{ label: "Open in its own window", hint: "To read beside something else", icon: <PopOut />, onSelect: popOut }] : []),
            ...(alone ? [] : ["divider" as const]),
            {
              label: paper.reading_status === "read" ? "Mark as in progress" : "Mark as read",
              onSelect: () => setStatus(paper.reading_status === "read" ? "in_progress" : "read"),
            },
            {
              label: "Export notes as Markdown",
              hint: "Highlights, margin notes and your summary",
              icon: <Download />,
              onSelect: () => {
                window.location.href = exportUrl(paper.id);
              },
            },
            {
              label: "Edit citation details",
              hint: "Authors, venue, DOI and BibTeX key",
              icon: <Pencil />,
              onSelect: () => setDetailsOpen(true),
            },
            ...(inTeam
              ? [{ label: "Show teammates’ notes on the pages", checked: layout.team, onSelect: () => setLayout({ team: !layout.team }) }]
              : []),
            "divider",
            {
              label: "Keyboard shortcuts",
              hint: "Or press ?",
              icon: <KeyboardIcon />,
              onSelect: () => setShortcutsOpen(true),
            },
            {
              label: "Show the tour",
              hint: "Where the reading tools are",
              icon: <HelpIcon />,
              onSelect: () => setTour("open"),
            },
            {
              label: "Send feedback",
              hint: "Report a bug or tell us what is missing",
              icon: <FeedbackIcon />,
              onSelect: () => openFeedback(),
            },
            {
              label: `Move panel to the ${layout.dock === "right" ? "left" : "right"}`,
              onSelect: () => setLayout({ dock: layout.dock === "right" ? "left" : "right" }),
            },
          ]}
        />
        <button
          className={`${railHidden ? "barButton" : "iconButton"} panelButton ${panelOpen ? "on" : ""}`}
          data-tour="panel"
          aria-pressed={panelOpen}
          aria-label={panelOpen ? "Collapse panel" : "Show panel"}
          onClick={togglePanel}
          title={withKey(panelOpen ? "Collapse panel" : "Show panel", "panel")}
        >
          <SidebarRight />
          {/* With nothing left of the panel beside the paper, its button says what it brings back. */}
          {railHidden && <span>Show panel</span>}
        </button>
        {end}
      </div>
      <ResearchQuestion folderId={paper.folder_id} place="reader" />
      {modelOpen && <ModelSettingsDialog onClose={() => setModelOpen(false)} />}
      {shortcutsOpen && <ShortcutsDialog command={commandKey()} onClose={() => setShortcutsOpen(false)} />}
      {ownModel && <p className="demoBanner">{ownModel}</p>}
      {aiStatus?.provider === "demo" && (
        <p className="demoBanner">
          Demo mode. Explanations are placeholders built from the paper&rsquo;s own sentences. {" "}
          <button className="textButton" onClick={() => setModelOpen(true)}>
            Choose Claude, ChatGPT or your own model
          </button>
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

      <NoteToolsProvider value={noteTools}>
      <div className={`readerBody ${panelShown ? "" : "panelClosed"} dock-${layout.dock}`}>
        <ContentsPanel
          doc={doc?.pdf ?? null}
          sizes={doc?.sizes ?? []}
          outline={outline}
          currentPage={currentPage}
          open={contentsOpen}
          onToggle={() => setContentsOpen((open) => !open)}
          onJump={jumpTo}
        />
        {figuresOpen && (
          <FiguresView
            paper={paper}
            pageLabels={pageLabels}
            doc={doc?.pdf ?? null}
            sizes={doc?.sizes ?? []}
            structure={structure}
            onBack={() => {
              setFiguresOpen(false);
              setPendingPage(currentPage);
            }}
            onJump={(page) => {
              setFiguresOpen(false);
              setPendingPage(page);
            }}
            onExplain={(image, page, label, text) => {
              setFiguresOpen(false);
              setPendingPage(page);
              runExplain(
                { label, image, source: text || undefined, page },
                { target: "snip", image_base64: image, text: text || undefined, page_number: page },
              );
            }}
            onAsk={(image, page, label, text) => {
              setFiguresOpen(false);
              setPendingPage(page);
              attachSnip({ image, page, label, text });
            }}
            onKeep={(label) => {
              const object = links?.objects.find((each) => each.label === label);
              if (!object) return;
              setFiguresOpen(false);
              setPendingPage(currentPage);
              keepOpen(object);
            }}
            onNotebook={({ page, label, caption }, { box, width, height }) => {
              setFiguresOpen(false);
              setPendingPage(currentPage);
              void addToNotebook({ type: "figure", paperId, page, label, caption, cut: { box }, width, height, work: workOf(paper) });
            }}
          />
        )}
        <div
          className={`pages ${figuresOpen ? "hiddenPages" : ""}`}
          ref={pagesRef}
          onMouseDown={() => (dragging.current = true)}
          onDragStart={(event) => {
            dragging.current = false; // the selected text is carried off, and no mouse button is let go
            if (!(event.target as Node).parentElement?.closest(".textLayer") || !carrySelection(event.dataTransfer)) return;
            event.dataTransfer.effectAllowed = "copy";
            setTimeout(() => setSelection(null), 0);
          }}
          onCopy={(event) => {
            if (!(event.target as HTMLElement).closest("input, textarea") && carrySelection(event.clipboardData)) event.preventDefault();
          }}
          onScroll={(event) => {
            const container = event.currentTarget;
            moveSelectionMenu(container.scrollTop);
            keepSoon();
            // The words it belongs to have moved from under the pointer.
            if (preview && !preview.enlarged) setPreview(null);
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
                  paperId={paper.id}
                  pageNumber={number}
                  opensHere={number === (pendingPage ?? 1)}
                  size={size}
                  scale={scale}
                  mode={mode}
                  pulse={pulsePage === number}
                  flash={flash && number >= flash.page && number <= (flash.pageEnd ?? flash.page) ? flash : null}
                  links={links?.index.pages[index]}
                  linkTarget={links?.target}
                  known={known}
                  onCheckCitation={(link) => void checkCitation(link, number)}
                  onFollow={(link) => {
                    setPreview(null);
                    void followLink(link, number);
                  }}
                  onObject={showObject}
                  outlined={outlined?.page === number ? regionOnPage(outlined, size) : null}
                  openHighlightId={openHighlight}
                  onOpenHandled={() => setOpenHighlight(null)}
                  highlights={highlights.filter((h) => h.page_number === number)}
                  notes={notes.filter((n) => n.page_number === number)}
                  teamNotes={teammatesNotes.filter((n) => n.page_number === number)}
                  onTeamNote={(note) => {
                    setTeamFocus({ id: note.id, key: Date.now() });
                    setTab("team");
                    setPanelOpen(true);
                  }}
                  blocks={structure?.[index]}
                  showMargin={layout.margin}
                  current={number === currentPage}
                  startsNote={number === noteStart}
                  onNoteStarted={() => setNoteStart(null)}
                  onSnip={(page, image, text, box, label) => {
                    const { x, y } = lastPointer.current;
                    setSnipChoice({
                      page,
                      box,
                      image,
                      text,
                      label: label ?? "Snipped region",
                      anchor: {
                        x,
                        y: y + 56 > window.innerHeight ? Math.max(8, y - 48) : y + 10,
                      },
                    });
                  }}
                  onHighlightNote={updateHighlightNote}
                  onHighlightDelete={deleteHighlight}
                  onNoteCreate={createNote}
                  onNoteUpdate={updateNote}
                  onNoteDelete={deleteNote}
                />
              );
            })}
          {cameFrom && (
            <div className="backPill">
              <button type="button" onClick={goBack} title="Back to where you were reading (Alt+Left)">
                <span aria-hidden>←</span> Back to page {cameFrom.page}
              </button>
              {followed && (
                <button type="button" onClick={() => void checkCitation(followed.link, followed.page)}>
                  {known.get(followed.link)?.paper_id === null ? "Find the cited paper" : "See the cited passage"}
                </button>
              )}
              <button type="button" className="backPillClose" onClick={() => setCameFrom(null)} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
        </div>
        <FoldsProvider key={paperId} start={start.summary ? { "my-summary": true } : returned?.folds} onChange={keepFolds}>
        {!panelShown && !panelHidden && (
          <PanelRail
            tab={tab}
            team={!!inTeam}
            dock={layout.dock}
            onTab={(next) => {
              setTab(next);
              setPanelOpen(true);
            }}
            onHide={() => setPanelHidden(true)}
          />
        )}
        {panelShown && (
        <SharingProvider value={sharing}>
        <SidePanel
          pageLabels={pageLabels}
          kept={
            kept && doc && (
              <KeptObject
                doc={doc.pdf}
                object={kept}
                onEnlarge={(object, anchor) => {
                  keepPreview();
                  overPreview.current = false;
                  setPreview({ object, anchor, enlarged: true });
                }}
                onClose={() => setKept(null)}
                {...objectActions}
              />
            )
          }
          tab={tab === "team" && !inTeam ? "overview" : tab}
          onTab={setTab}
          paper={paper}
          level={level}
          onLevel={setLevelEverywhere}
          onStatus={setStatus}
          findText={findText}
          onFindText={setFindText}
          page={currentPage}
          onCreateNote={noteInView}
          onAddNotes={addNotes}
          code={{ repositories, onRepositories: setRepositories, onLinksChanged: loadRepositories, outline, search: codeSearch, onSearch: setCodeSearch }}
          citation={citation}
          onCitationClose={() => setCitation(null)}
          onCitedAdded={() => void markCitations()}
          chat={chat}
          liveAnswer={liveAnswer}
          attached={attached?.text ?? null}
          attachedLabel={attached?.label ?? null}
          attachedImage={attached?.image ?? null}
          onClearAttached={() => setAttached(null)}
          citing={citing}
          citeFailed={citeFailed}
          onCite={cite}
          onCiteDropped={dropCite}
          onFollowUp={followUp}
          onAsk={ask}
          onCancelQueued={cancelQueued}
          onRetry={retryFailed}
          onFailedDropped={dropFailed}
          onChangesUndone={changesUndone}
          ownModel={!!ownModel}
          answeredBy={answeredBy(aiStatus)}
          onPlan={aiStatus?.provider === "chatgpt"}
          hardHint={hardHint(aiStatus)}
          passagesFirst={!!aiStatus?.savings?.includes("passages-first")}
          onModel={() => setModelOpen(true)}
          onExplainAttached={() => {
            if (!attached) return;
            const passage = attached;
            setAttached(null);
            if (passage.image) explainSnip({ ...passage, image: passage.image, label: passage.label ?? "Snipped region" });
            else explainText(passage.text, passage.page, passage.label ? "Found sentences" : "Selection");
          }}
          onClearChat={(what) =>
            void client.clearChat(paper.id, what).then(() => {
              if (what === "cite") return setChat((current) => ({ ...current, messages: current.messages.filter(({ kind }) => kind !== "cite") }));
              // Waiting questions go too; the one already on its way still lands.
              jobs.current = jobs.current.slice(0, 1);
              setChat((current) => ({
                messages: current.messages.filter(({ kind }) => kind === "cite"),
                queue: current.queue.slice(0, 1),
                failed: [],
                images: {},
              }));
            }, reportError)
          }
          onJump={(page, quote, pageEnd) => jumpTo(page, true, quote, pageEnd)}
          onSummary={saveSummary}
          onWhySaved={async (saved_note) => {
            await client.updatePaper(paperId, { saved_note });
            setPaper((current) => (current ? { ...current, saved_note } : current));
          }}
          onEditDetails={() => setDetailsOpen(true)}
          places={places}
          onPlace={changePlace}
          teamFocus={teamFocus}
          highlights={highlights}
          notes={notes}
          backlinks={backlinks}
          unsent={getUnsent}
          onUnsent={keepUnsent}
          onDeleteHighlight={deleteHighlight}
          onDeleteNote={deleteNote}
          onUpdateHighlightNote={updateHighlightNote}
          onUpdateNote={updateNote}
          undo={undo}
          dock={layout.dock}
          onDock={(dock) => setLayout({ dock })}
          onCollapse={() => setPanelOpen(false)}
          width={layout.width}
          onWidth={(width) => setLayout({ width })}
        />
        </SharingProvider>
        )}
        </FoldsProvider>
      </div>
      </NoteToolsProvider>

      {choosing && (
        <Dialog
          title="Choose a notebook"
          className="tabSwitcher"
          onClose={() => {
            choosing.done(null);
            setChoosing(null);
          }}
        >
          <p className="hint">What you add from this paper goes there.</p>
          <NotebookChoice
            folderId={folderId}
            onChoose={(id) => {
              rememberNotebook(id, { paperId, folderId });
              choosing.done(id);
              setChoosing(null);
            }}
            onError={reportError}
          />
        </Dialog>
      )}

      {sent && (
        <div className="sentAway" role="status">
          <span>{sent.says}</span>
          {sent.undo && (
            <button
              type="button"
              className="textButton"
              onClick={() => {
                setSent(null);
                sent.undo!().then(refreshUses, () => setError("It couldn’t be taken back, as the notebook was changed since. Take it out there."));
              }}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            className="textButton"
            onClick={() => {
              setSent(null);
              if (hasWindow(notebookWindow(sent.notebookId))) openNotebookWindow(sent.notebookId);
              else onNotebook(sent.notebookId, true);
            }}
          >
            Open
          </button>
        </div>
      )}

      {preview && doc && !figuresOpen && (
        <ObjectPreview
          key={`${preview.object.label}-${preview.object.page}`}
          doc={doc.pdf}
          object={preview.object}
          anchor={preview.anchor}
          scale={preview.enlarged ? Math.max(scale, 1.4) : scale}
          onEnter={() => (overPreview.current = true)}
          onLeave={() => {
            overPreview.current = false;
            closePreviewSoon();
          }}
          onKeep={preview.enlarged || kept === preview.object ? undefined : keepOpen}
          {...objectActions}
        />
      )}

      {snipChoice && !figuresOpen && (
        <SnipMenu
          choice={snipChoice}
          onExplain={() => {
            setSnipChoice(null);
            explainSnip(snipChoice);
          }}
          onAttach={() => {
            setSnipChoice(null);
            attachSnip(snipChoice);
          }}
          onNotebook={() => {
            setSnipChoice(null);
            const { page, box } = snipChoice;
            void addToNotebook({
              type: "figure",
              paperId,
              page,
              label: "",
              caption: "",
              cut: { box },
              width: box.right - box.left,
              height: box.bottom - box.top,
              work: workOf(paper),
            });
          }}
          onCancel={() => setSnipChoice(null)}
        />
      )}

      {selectionShown && (
        <div
          className="selectionMenu"
          role="toolbar"
          aria-label="Selected text"
          style={at(selectionShown.anchor)}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <button
            className="button small primary"
            title={withKey("Explain this text", "explain")}
            onClick={() => explainSelection(selectionShown)}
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
                title={color === "yellow" ? withKey("Highlight in yellow", "highlight") : `Highlight in ${color}`}
                onClick={() => void addHighlight(color, false)}
              />
            ))}
          </span>
          <span className="menuDivider" aria-hidden="true" />
          <button className="menuButton" title={withKey("Highlight it and write a note", "note")} onClick={() => void addHighlight("yellow", true)}>
            Add note
          </button>
          {roomy && (
            <>
              <button
                className={`menuButton ${selectionCite ? "on" : ""}`}
                aria-haspopup="menu"
                aria-expanded={selectionCite}
                onClick={() => setSelectionCite((open) => !open)}
                title={withKey(CITE_HINT, "citeText")}
              >
                Copy or cite
              </button>
              <button className="menuButton" title={`${withKey(notebookHint, "keepText")}. You can also drag it there.`} onClick={() => selectionToNotebook(selectionShown)}>
                Add to notebook
              </button>
            </>
          )}
          {/* One list at a time: this one takes the place of the ways to cite. */}
          <span role="presentation" onClickCapture={() => setSelectionCite(false)}>
            <Menu
              label="More for this text"
              buttonClassName="iconButton small"
              button={<More />}
              title="More"
              align="end"
              items={[
                ...(roomy
                  ? []
                  : [
                      { label: "Copy or cite", hint: CITE_HINT, onSelect: () => setSelectionCite(true) },
                      { label: "Add to notebook", hint: notebookHint, onSelect: () => selectionToNotebook(selectionShown) },
                    ]),
                {
                  label: "Ask in chat",
                  hint: "Attach it to a question of your own",
                  onSelect: () => {
                    setAttached({ text: selectionShown.text, page: selectionShown.segments[0].page });
                    setSelection(null);
                    openAsk("ask");
                    setPanelOpen(true);
                  },
                },
                {
                  label: "Add to another notebook…",
                  hint: "Choose which, or start one",
                  onSelect: () => {
                    const clip = passageOf(selectionShown.segments, selectionShown.text);
                    setSelection(null);
                    void addToNotebook(clip, true);
                  },
                },
                ...(repositories.length > 0
                  ? [
                      {
                        label: "Find in code",
                        hint: "The parts of the paper’s code that share words with this",
                        onSelect: () => {
                          setCodeSearch(selectionShown.text.slice(0, 8000));
                          setSelection(null);
                          setTab("overview");
                          setPanelOpen(true);
                        },
                      },
                    ]
                  : []),
              ]}
            />
          </span>
        </div>
      )}
      {selectionShown && selectionLocator && selectionCite && (
        <div
          className={`selectionCiteWrap ${selectionShown.anchor.y > window.innerHeight - 280 ? "above" : ""}`}
          style={at(selectionShown.anchor)}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <SelectionCite
            paper={paper}
            quote={selectionShown.text}
            locator={selectionLocator}
            printed={selectionLocator.printed}
            onChangeStyle={() => {
              setSelection(null);
              setCiteOpen(true);
            }}
            onDone={() => setSelectionCite(false)}
          />
        </div>
      )}

      {detailsOpen && (
        <PaperDetailsDialog
          paper={paper}
          team={[...new Set(correctable.map((place) => place.team_name))].join(" and ")}
          onLookUp={(query) => client.lookupDetails(paper.id, query)}
          onSave={async (details, forTeam) => {
            const updated = await client.updatePaper(paper.id, details);
            setPaper(updated);
            if (updated.title !== paper.title) void refreshPaperTitles();
            if (forTeam) for (const place of correctable) await client.updateTeamPaper(place.team_paper.id, forTeam);
            setDetailsOpen(false);
          }}
          onClose={() => setDetailsOpen(false)}
        />
      )}
      {showsTour && <Tour id="reader" within={root} steps={narrow ? READER_TOUR_NARROW : READER_TOUR} onClose={() => setTour("closed")} />}
    </div>
  );
});

function regionOnPage({ region }: PaperObject, size: PageSize): Rect {
  return {
    x: region.left / size.width,
    y: region.top / size.height,
    w: (region.right - region.left) / size.width,
    h: (region.bottom - region.top) / size.height,
  };
}

/** Where a menu over the paper points to; the style sheet keeps it inside the window. */
const at = ({ x, y }: { x: number; y: number }) => ({ "--x": `${x}px`, "--y": `${y}px` }) as React.CSSProperties;

/** After a snip: explain it now, or attach it to a question of the reader's own. */
function SnipMenu({
  choice,
  onExplain,
  onAttach,
  onNotebook,
  onCancel,
}: {
  choice: SnipChoice;
  onNotebook: () => void;
  onExplain: () => void;
  onAttach: () => void;
  onCancel: () => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div
      className="selectionMenu snipMenu"
      role="toolbar"
      aria-label="Snipped region"
      style={at(choice.anchor)}
      onPointerUp={(event) => event.stopPropagation()}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a local data: URL */}
      <img className="snipThumb" src={choice.image} alt="" aria-hidden />
      <button ref={first} className="button small primary" onClick={onExplain}>
        Explain now
      </button>
      <button className="menuButton" onClick={onAttach} title="Attach it to the chat box and write your own question">
        Ask about it…
      </button>
      <button className="menuButton" onClick={onNotebook} title="Put the picture in your notebook, with a link to its page">
        Add to notebook
      </button>
      <button className="iconButton small" onClick={onCancel} aria-label="Discard snip" title="Discard (Esc)">
        <Close />
      </button>
    </div>
  );
}
