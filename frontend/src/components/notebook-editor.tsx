"use client";

import { Placeholder } from "@tiptap/extensions";
import { TextSelection } from "@tiptap/pm/state";
import { useEditor, type Editor, type JSONContent } from "@tiptap/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { openFeedback } from "@/lib/feedback";
import { client, type ConnectedPassage, type Notebook, type NotebookSummary, type NotebookVersion } from "@/lib/api";
import { useCitePrefs } from "@/lib/cite-prefs";
import { takeAdditions } from "@/lib/notebook-append";
import { countsBefore, itemsIn } from "@/lib/notebook-numbers";
import { headingsIn, resolveLink, takeAnchors, withLinksAsText } from "@/lib/notebook-links";
import { citationsIn, citedSignature, formatCitations, NO_CITATIONS, textOf, workKey, type FormattedCitations } from "@/lib/notebook-citations";
import { addToOutline, outlineNear, SIDES, withoutOutlines } from "@/lib/notebook-argument";
import { citationNode, clipNodes, noteClip, readClip, receiveClips, workOf, type Clip } from "@/lib/notebook-clips";
import { citeSentence, insertBlocks, insertClip, sentenceAt, takeOver, writingAt } from "@/lib/notebook-edit";
import { drawFigure } from "@/lib/notebook-figures";
import { citedHtml, figureFiles, figureKey, imageKey, toHtml, toMarkdown, type NotebookExport } from "@/lib/notebook-export";
import { enterTable, fillEvidence, type EvidenceRow } from "@/lib/notebook-evidence";
import { Comments, placeAt, rangeOf, threadsOf } from "@/lib/notebook-comments";
import { Find } from "@/lib/notebook-find";
import { addPicture, pastedPictures, PICTURE_TYPES, pictureToExport } from "@/lib/notebook-images";
import { NOTHING_WRITTEN, type Writing } from "@/lib/notebook-notes";
import { listsFromWord } from "@/lib/notebook-paste";
import { keepPlace, readPlace, scrollPlace, scrollToPlace, type NotebookPlace } from "@/lib/notebook-place";
import { pageOf } from "@/lib/notebook-format";
import { accepted } from "@/lib/notebook-suggest";
import { curlyQuotes } from "@/lib/notebook-typing";
import { citeCopiesAs, countWords, eachNode, notebookSchema, usedNotes, type FigureAttrs, type ImageAttrs } from "@/lib/notebook-schema";
import { forgetWriting, lastSave, NotebookSaver, unsavedWriting, type SaveStatus } from "@/lib/notebook-saver";
import { rememberNotebook } from "@/lib/notebook-beside";
import { changeNotebook, folders as folderStore, forgetNotice, libraryPapers, notebookPlaces, notebooks, noticeOf, outsideSources, refreshLinks, refreshUses, usePins, useWorks } from "@/lib/notebook-store";
import { NO_TRAIL, goToUse, placeOfBlock, placeOfHeading, placeOfUse, receiveUses, trailAt } from "@/lib/notebook-trail";
import { trashNotebook } from "@/lib/notebook-trash";
import { announceWriting, followWriting, showNotebook } from "@/lib/notebook-windows";
import { notebookPassageHref } from "@/lib/passage-link";
import { folderQuestion } from "@/lib/research-topic";
import { placeOfWork, retractedIn, useRetractions } from "@/lib/retractions";
import { copyLater } from "@/lib/copy";
import { fileName, pictureBytes, saveBlob, saveFile, zipOf } from "@/lib/save-file";
import { inDesktopApp, leaveTo } from "@/lib/windows";
import { useFormatter, StyleSelect } from "./cite-tools";
import { Dialog } from "./dialog";
import { ClockIcon, CommentIcon, Copy, DocIcon, Download, FeedbackIcon, FindIcon, FolderIcon, LinkIcon, More, NotebookIcon, OutlineIcon, PageIcon, QuoteIcon, Search, SidebarRight, Trash, Warning } from "./icons";
import { laterComponent } from "@/lib/later";
import { Menu, type MenuItem } from "./menu";
import { MoveDialog } from "./move-dialog";
import { ArgumentWithView } from "./notebook-argument";
import { CiteMenu } from "./notebook-cite-menu";
import { CommentBox, CommentsDialog, useNotebookComments, useOpenThread } from "./notebook-comments";
import { FiguresPanel } from "./notebook-figures";
import { CitationWithView, FigureWithView, ImageWithView, NotebookLinkWithView, NotebookProvider, PassageWithView, TableWithCaption, type Place } from "./notebook-nodes";
import { ListChat, type AskedFrom } from "./list-chat";
import { NotesPanel, type NotesTab } from "./notebook-notes";
import { NotebookFind } from "./notebook-find";
import { FindBar } from "./notebook-find-bar";
import { LayoutDialog, PagedWriting, type LayoutKind } from "./notebook-layout";
import { Outline } from "./notebook-outline";
import { NotebookPicker } from "./notebook-picker";
import { ReferencesPanel } from "./notebook-references";
import { BlockHandle } from "./notebook-block-handle";
import { SlashMenu } from "./notebook-insert";
import { ReviewBar } from "./notebook-review";
import { Toolbar } from "./notebook-toolbar";
import { commandKey } from "./tab-switcher";
import { AnswerCard, EvidenceDialog, FindAnswersDialog } from "./notebook-evidence";
import { FootnoteEditor, FootnoteList } from "./notebook-footnote";
import { LinkMenu } from "./notebook-link-menu";
import { ShareDialog } from "./notebook-share";
import { SideHandle } from "./side-handle";
import { TrailPanel } from "./notebook-trail";
import { RecordDialog } from "./notebook-record";
import { OutsideSourceDialog } from "./outside-source";
import { ReferenceList } from "./reference-list";
import { ResearchQuestion } from "./research-question";

const SourceFinder = laterComponent(() => import("./source-finder").then((code) => code.SourceFinder));
const NotebookVersions = laterComponent(() => import("./notebook-versions").then((code) => code.NotebookVersions));
const EquationBuilder = laterComponent(() => import("./equation-builder").then((code) => code.EquationBuilder));

/** Writing is still for this long before the notes that go with it are looked up. */
const PAUSE_MS = 1200;
/** Characters of a selection or paragraph that go with a question. */
const MOST_ASKED = 8000;

const NO_PAPERS: [] = [];
const NO_ACTIONS: BarAction[] = [];
const WRITING_STARTERS = [
  "What in my notes and papers bears on this paragraph?",
  "What have I not considered here?",
  "Which claims in this notebook have no source yet?",
  "Where do my papers disagree on this?",
];
const QUESTION_STARTERS = [
  "What have I noted so far on my research question?",
  "Where do my papers disagree on my research question?",
  "What does my research question still leave open?",
];
const BLANK_STARTERS = ["Which of my papers disagree with each other, and on what?", "Which of my notes have to do with one another?"];

export type NotebookPart = "write" | Beside;
type Beside = "notes" | "find" | "references" | "figures" | "trail" | "ask";

const BESIDE: Record<Beside, string> = { find: "Find", notes: "Notes", references: "References", figures: "Figures", trail: "Trail", ask: "Ask" };
/** The tabs that an icon is enough for. */
const TAB_ICONS: Partial<Record<string, React.ReactNode>> = { Find: <Search /> };
const iconTab = (label: string) => (TAB_ICONS[label] ? { "aria-label": label, title: TAB_HINTS[label], className: "iconTab" } : {});
const TAB_HINTS: Partial<Record<string, string>> = { Find: "Find in your papers, notes and notebooks" };

interface Loaded {
  notebook: Notebook;
  /** What to open with: what is saved, or what was written here since. */
  content: JSONContent;
  /** Writing from this browser that a newer version on the server does not have. */
  apart: JSONContent | null;
  /** The writing on screen has not been saved yet. */
  unsaved: boolean;
}

/** A notebook, loaded anew for each id. */
export function NotebookEditor({ id, ...rest }: EditorProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        // Written on another page a moment ago, it may still be on its way.
        await lastSave(id).catch(() => undefined);
        const notebook = await client.notebook(id);
        if (stopped) return;
        const saved = notebook.content as JSONContent;
        const draft = unsavedWriting(id);
        const differs = !!draft && JSON.stringify(draft.content) !== JSON.stringify(saved);
        if (!differs) forgetWriting(id);
        const mine = differs && draft.revision === notebook.revision;
        rememberNotebook(id, { folderId: notebook.folder_id });
        setLoaded({ notebook, content: mine ? draft.content : saved, apart: differs && !mine ? draft.content : null, unsaved: mine });
      } catch (caught) {
        if (!stopped) setError((caught as Error).message);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [id, asked]);
  if (error) {
    return (
      <div className="nbProblem">
        <p className="error" role="alert">
          {error === "notebook not found" ? "This notebook was deleted, or it isn’t yours." : error}
        </p>
        {rest.onGone ? (
          <button type="button" className="button" onClick={rest.onGone}>
            {rest.goneLabel ?? "Choose another"}
          </button>
        ) : (
          <Link className="button" href="/">
            Back to the library
          </Link>
        )}
      </div>
    );
  }
  if (!loaded) {
    return (
      <p className="hint nbProblem" role="status">
        <span className="spinner" aria-hidden /> Opening your notebook…
      </p>
    );
  }
  return (
    <LoadedNotebook
      key={`${id}-${asked}`}
      loaded={loaded}
      {...rest}
      onReload={() => {
        setLoaded(null);
        setAsked((count) => count + 1);
      }}
    />
  );
}

/** What has a button in the bar while there is room for it, and is in the menu otherwise. */
export type BarAction = MenuItem & {
  /** The word on the button. */
  short: string;
  /** Known by its icon, so the button has no word. */
  plain?: boolean;
};

/** What of those fits: beside a paper in the row of tabs, and else in the bar. */
function useBarRoom(layout: "page" | "pane") {
  const [width, setWidth] = useState(0);
  const bar = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const icons = layout === "page" && width >= 1320;
  // What else is there: the tabs and Export, or the name of the notebook, its state and Export.
  const room = width - (layout === "page" ? 590 : 362);
  const fitting = (actions: BarAction[]): number => {
    if (icons) return actions.length;
    let left = room;
    const over = actions.findIndex(({ plain }) => (left -= plain ? 34 : 66) < 0);
    return over < 0 ? actions.length : over;
  };
  return { bar, icons, inRow: layout === "pane" && width >= 422, fitting };
}

export interface EditorProps {
  id: string;
  /** Alone on a page with the notes beside it, or in a panel beside a paper, one part at a time. */
  layout: "page" | "pane";
  onOpen: (place: Place) => void;
  /** At the start of the bar. */
  lead?: React.ReactNode;
  /** What can be done with this side of the screen, before the notebook's own options. */
  actions?: BarAction[];
  /** After the options. */
  end?: React.ReactNode;
  /** Kept, but not on screen, or not the one being written in. */
  away?: boolean;
  /** Each new number above 0 puts the keyboard in the writing. */
  focused?: number;
  /** After the notebook is deleted. */
  onDeleted?: () => void;
  /** After the notebook is deleted, or was not found. */
  onGone?: () => void;
  /** What the button for that says when it was not found. */
  goneLabel?: string;
  /** Shows another notebook in place of this one. */
  onNotebook?: (id: string) => void;
  /** The folder of the paper beside it, whose question the reader shows already. */
  readingFolder?: string | null;
}

function LoadedNotebook({ loaded, layout, onOpen, lead, actions = NO_ACTIONS, end, away = false, focused = 0, onDeleted, onGone, onNotebook, readingFolder, onReload }: Omit<EditorProps, "id"> & { loaded: Loaded; onReload: () => void }) {
  const router = useRouter();
  /** To another page, which a notebook in its own window leaves to another window. */
  const go = useCallback((href: string) => void (leaveTo(href) || router.push(href)), [router]);
  const { id } = loaded.notebook;
  const showNotebookHere = (other: string) => {
    if (onNotebook) onNotebook(other);
    else go(`/notebooks/${other}`);
  };
  const toNotebook = useRef(showNotebookHere);
  useEffect(() => {
    toNotebook.current = showNotebookHere;
  });
  const [notebook, setNotebook] = useState<NotebookSummary>(loaded.notebook);
  const [title, setTitle] = useState(loaded.notebook.title);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [words, setWords] = useState(() => countWords(loaded.content));
  const [most, setMost] = useState(() => pageOf(loaded.content.attrs?.page).words);
  const [apart, setApart] = useState(loaded.apart);
  const [error, setError] = useState<string | null>(null);
  // Everything opens as it was left in this browser.
  const [left] = useState(() => readPlace(id));
  const [part, setPart] = useState<NotebookPart>(left.part ?? "write");
  const [side, setSide] = useState<Beside>(left.side ?? "notes");
  const [tab, setTab] = useState<NotesTab>(left.tab ?? "relevant");
  useEffect(() => keepPlace(id, layout === "pane" ? { part, tab } : { side, tab }), [id, layout, part, side, tab]);
  const [asked, setAsked] = useState<string | null>(null);
  const [writing, setWriting] = useState<Omit<Writing, "question">>(NOTHING_WRITTEN);
  const [used, setUsed] = useState(() => usedNotes(loaded.content));
  const [switching, setSwitching] = useState(false);
  /** Where the footnote is that is being written. */
  const [footnote, setFootnote] = useState<number | null>(null);
  const closeFootnote = useCallback(() => setFootnote(null), []);
  /** An evidence table that is being set up, the cell of one that was clicked, and one to find answers for. */
  const [tabling, setTabling] = useState(false);
  const [answer, setAnswer] = useState<{ pos: number; byKey: boolean } | null>(null);
  const closeAnswer = useCallback(() => setAnswer(null), []);
  const [answering, setAnswering] = useState<number | null>(null);
  /** The list of comments is open, for the words that were selected then. */
  const [listingComments, setListingComments] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [math, setMath] = useState<{ latex: string; at: number | null; block: boolean } | null>(null);
  const [linking, setLinking] = useState(false);
  /** The sentence a source is looked for, and where it ends, moved along with what is written meanwhile. */
  const [sought, setSought] = useState<{ key: string; text: string; end: { at: number } } | "nothing" | null>(null);
  const [source, setSource] = useState<{ query: string; at: { from: number; to: number } } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  /** The writing as it was when the version history was opened. */
  const [history, setHistory] = useState<JSONContent | null>(null);
  // The writing that a record is being made of.
  const [recording, setRecording] = useState<JSONContent | null>(null);
  const [moving, setMoving] = useState(false);
  const [listing, setListing] = useState(false);
  const [finding, setFinding] = useState<{ words: string } | null>(null);
  // A question from Find, for the chat to answer.
  const [sent, setSent] = useState<string | null>(null);
  /** What is looked for in the papers and other notebooks. */
  const [sifted, setSifted] = useState("");
  const [outlined, setOutlined] = useState(layout === "page" && !!left.outline);
  const [folded, setFolded] = useState(left.folded ?? false);
  useEffect(() => keepPlace(id, layout === "page" ? { outline: outlined, folded } : {}), [id, layout, outlined, folded]);
  // Another notebook was opened beside it, or closed. The writing is what stays in view.
  const [laidOut, setLaidOut] = useState(layout);
  if (laidOut !== layout) {
    setLaidOut(layout);
    setPart("write");
    setOutlined(layout === "page" && !!readPlace(id).outline);
  }
  const works = useWorks();
  const retractions = useRetractions(works);
  const papers = libraryPapers.use();
  const folders = folderStore.use();
  const pins = usePins(id);
  const prefs = useCitePrefs();
  const { format, error: styleError } = useFormatter(prefs.style);
  const report = useCallback((caught: unknown) => setError((caught as Error).message), []);

  const [saver] = useState(
    () =>
      new NotebookSaver(id, loaded.notebook.revision, (now, saved) => {
        setStatus(now);
        if (saved !== undefined) {
          setWords(saved);
          refreshUses();
        }
      }),
  );

  const paperList = useRef(papers ?? []);
  useEffect(() => {
    paperList.current = papers ?? [];
  }, [papers]);

  const [busy, setBusy] = useState<string | null>(null);
  /** Where pictures that are still being added go, moved along with what is written meanwhile. */
  const awaited = useRef(new Set<{ at: number }>());
  const addFiles = useRef<(chosen: File[], at?: number) => void>(() => undefined);

  const pause = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [trail, setTrail] = useState(NO_TRAIL);
  /** The claim of the outline that a note is added to. */
  const [claim, setClaim] = useState<string | null>(null);
  const follow = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sig, setSig] = useState(() => ({ text: citedSignature(loaded.content), doc: loaded.content }));
  const read = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readAgain = useCallback((doc: JSONContent) => {
    const notes = usedNotes(doc);
    // The same set while it holds the same, so that the notes beside the writing stay as they are.
    setUsed((now) => (now.size === notes.size && [...notes].every((each) => now.has(each)) ? now : notes));
    setWords(countWords(doc));
    setMost(pageOf(doc.attrs?.page).words);
    const text = citedSignature(doc);
    setSig((now) => (now.text === text ? now : { text, doc }));
  }, []);

  const editorRef = useRef<Editor | null>(null);
  const thread = useOpenThread();
  const placed = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  /** The scroll to go back to, until the writing is on screen to do so. */
  const scrollTo = useRef<NotebookPlace["scroll"] | null>(left.scroll);
  const placing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepNow = useCallback(() => {
    if (placing.current) clearTimeout(placing.current);
    placing.current = null;
    const now = editorRef.current;
    if (!now || now.isDestroyed) return;
    const { from, to } = now.state.selection;
    const scroll = scroller.current && !scrollTo.current && scrollPlace(scroller.current);
    keepPlace(id, { ...(placed.current ? { selection: { from, to } } : {}), ...(scroll ? { scroll } : {}) });
  }, [id]);
  const keepSoon = useCallback(() => {
    placing.current ??= setTimeout(keepNow, 300);
  }, [keepNow]);
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      ...notebookSchema({
        citation: CitationWithView,
        passage: PassageWithView,
        figure: FigureWithView,
        image: ImageWithView,
        table: TableWithCaption,
        link: NotebookLinkWithView,
        argument: ArgumentWithView,
        onMath: (latex, at, block) => setMath({ latex, at, block }),
        onFootnote: setFootnote,
        onAnswer: (pos, byKey) => setAnswer({ pos, byKey }),
        onOwnRef: (item) => goToUse({ notebookId: id, item }),
        numbered: loaded.notebook.numbered,
      }),
      Find.configure({ onOpen: () => setFinding((now) => now ?? { words: "" }) }),
      Comments.configure({ onOpen: thread.show, onComment: thread.start }),
      Placeholder.configure({ placeholder: "Write, press / to add something, or @ to cite" }),
    ],
    content: loaded.content,
    editorProps: {
      attributes: { class: "nbWriting", "aria-label": "Notebook", role: "textbox", "aria-multiline": "true", spellcheck: "true" },
      handleDrop: (view, event, _slice, moved) => {
        const clip = moved ? null : readClip(event.dataTransfer);
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (!editorRef.current) return false;
        // A picture from another notebook comes as writing, with its caption, and as a file too.
        const writing = event.dataTransfer?.getData("text/html").includes("data-pm-slice");
        const files = moved || writing ? [] : [...(event.dataTransfer?.files ?? [])];
        if (!clip && files.length) {
          event.preventDefault();
          addFiles.current(files, at);
          return true;
        }
        if (!clip) return false;
        event.preventDefault();
        insertClip(editorRef.current, clip, paperList.current, at);
        return true;
      },
      transformPastedHTML: listsFromWord,
      handlePaste: (_view, event) => {
        const clip = readClip(event.clipboardData);
        if (!editorRef.current) return false;
        const pictures = clip ? [] : pastedPictures(event.clipboardData);
        if (pictures.length) addFiles.current(pictures);
        if (!clip) return pictures.length > 0;
        insertClip(editorRef.current, clip, paperList.current);
        return true;
      },
      handleDOMEvents: {
        beforeinput: (_view, event) => {
          // What is dragged to another notebook is copied: the browser would take it out of this one.
          if (event.inputType !== "deleteByDrag") return false;
          event.preventDefault();
          return true;
        },
        drop: () => {
          // Tiptap deletes what is selected in the editor that it thinks a drag came from. It goes on
          // thinking so after a citation was moved, as the browser never says that such a drag ended,
          // and would take out the next figure that is moved. What was moved has been taken care of.
          window.dispatchEvent(new Event("dragend"));
          return false;
        },
        contextmenu: (view, event) => {
          const { from, to } = view.state.selection;
          const text = view.state.doc.textBetween(from, to, " ", " ").trim();
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? -1;
          // The browser's own menu has the spelling: it stays for a single word, and with Shift.
          if (event.shiftKey || !/\S\s+\S/.test(text) || at < from || at > to) return false;
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, text });
          return true;
        },
      },
    },
    onFocus: () => void (placed.current = true),
    onUpdate: ({ editor }) => {
      saver.change(() => editor.getJSON());
      if (read.current) clearTimeout(read.current);
      read.current = setTimeout(() => readAgain(editor.getJSON()), 150);
    },
    onTransaction: ({ editor, transaction }) => {
      for (const each of awaited.current) each.at = transaction.mapping.map(each.at, -1);
      if (!transaction.docChanged && !transaction.selectionSet) return;
      keepSoon();
      if (follow.current) clearTimeout(follow.current);
      follow.current = setTimeout(() => {
        if (editor.isDestroyed) return;
        setClaim(outlineNear(editor.state.doc, editor.state.selection.from)?.claim ?? null);
        const next = trailAt(editor);
        setTrail((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      }, 120);
      if (pause.current) clearTimeout(pause.current);
      pause.current = setTimeout(() => !editor.isDestroyed && setWriting(writingAt(editor)), PAUSE_MS);
    },
  });
  useEffect(() => {
    editorRef.current = editor;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- what is in the writing is known once the editor is there
    if (editor) setClaim(outlineNear(editor.state.doc, 0)?.claim ?? null);
    if (!editor || !left.selection || placed.current) return;
    // The caret goes back without taking the keyboard from the paper beside it.
    const { doc, tr } = editor.state;
    const within = (at: number) => doc.resolve(Math.max(0, Math.min(Number(at) || 0, doc.content.size)));
    editor.view.dispatch(tr.setSelection(TextSelection.between(within(left.selection.from), within(left.selection.to))).setMeta("addToHistory", false));
    placed.current = true;
  }, [editor, left]);
  const commented = useNotebookComments(id, editor, status === "saved", thread);
  const laidOutBefore = useRef(layout);
  useEffect(() => {
    if (!editor) return;
    // The lines break elsewhere now, so the same height is another place in the writing.
    if (laidOutBefore.current !== layout) scrollTo.current = readPlace(id).scroll ?? null;
    laidOutBefore.current = layout;
    const frame = requestAnimationFrame(() => {
      if (scrollTo.current && scroller.current && scrollToPlace(scroller.current, scrollTo.current)) scrollTo.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, id, part, layout, away]);

  useEffect(() => {
    if (!editor || !focused) return;
    // After the tab or the switcher that led here has let go of it.
    const frame = requestAnimationFrame(() => editor.isDestroyed || editor.view.focus());
    return () => cancelAnimationFrame(frame);
  }, [editor, focused]);

  // What was written here before and never saved goes to the server now.
  useEffect(() => {
    if (editor && loaded.unsaved) saver.change(() => editor.getJSON());
  }, [editor, loaded.unsaved, saver]);

  useEffect(() => {
    const onHide = () => {
      keepNow();
      saver.keep();
      void saver.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") return;
      keepNow();
      void saver.flush();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      if (pause.current) clearTimeout(pause.current);
      if (read.current) clearTimeout(read.current);
      if (follow.current) clearTimeout(follow.current);
      if (placing.current) clearTimeout(placing.current);
    };
  }, [saver, keepNow]);
  // The editor is taken down with the page: the writing is read before that.
  const leave = useRef(() => saver.leave());
  useEffect(() => {
    const left = leave.current;
    return () => left();
  }, []);

  const rename = useCallback(
    (next: string) => {
      const clean = next.trim();
      if (clean === notebook.title) return;
      client.updateNotebook(id, { title: clean }).then((saved) => {
        setNotebook(saved);
        changeNotebook(saved);
      }, report);
    },
    [id, notebook.title, report],
  );

  const change = (patch: { folder_id?: string | null; pin_question?: boolean; numbered?: boolean }) =>
    client.updateNotebook(id, patch).then((saved) => {
      setNotebook(saved);
      changeNotebook(saved);
    }, report);

  const insert = useCallback(
    (clip: Clip) => {
      const now = editorRef.current;
      if (!now) return;
      setPart("write");
      // The writing has to be on screen to be scrolled to. Behind other windows, nothing is drawn.
      (document.hidden ? setTimeout : requestAnimationFrame)(() => {
        // Before the writer has put the caret anywhere, new things go to the end.
        if (!placed.current) now.commands.setTextSelection(now.state.doc.content.size);
        placed.current = true;
        insertClip(now, clip, paperList.current);
      });
    },
    [],
  );
  /** `at`: where they were dropped; otherwise they go where the writer is. */
  async function addPictures(chosen: File[], droppedAt?: number) {
    const now = editorRef.current;
    if (!now) return;
    // Before the writer has put the caret anywhere, new things go to the end.
    const at = droppedAt ?? (placed.current ? undefined : now.state.doc.content.size);
    const place = { at: at ?? now.state.selection.to };
    const writer = { at: now.state.selection.to };
    awaited.current.add(place).add(writer);
    setBusy(chosen.length === 1 ? "Adding the picture…" : `Adding ${chosen.length} pictures…`);
    const added = await Promise.allSettled(chosen.map(addPicture));
    awaited.current.delete(place);
    awaited.current.delete(writer);
    setBusy(null);
    const failed = added.find((each) => each.status === "rejected");
    if (failed) report(failed.reason);
    const pictures = added.flatMap((each) => (each.status === "fulfilled" ? [{ type: "image", attrs: each.value }] : []));
    if (!pictures.length || now.isDestroyed) return;
    // Someone who went on writing keeps the caret where it is.
    insertBlocks(now, pictures, place.at, { dropped: at !== undefined, stay: now.state.selection.to !== writer.at });
    placed.current = true;
  }
  useEffect(() => {
    addFiles.current = (chosen, at) => void addPictures(chosen, at);
  });

  useEffect(() => (editor && !away ? receiveClips(insert) : undefined), [editor, away, insert]);
  useEffect(() => (editor ? takeAdditions(id, insert) : undefined), [editor, id, insert]);
  useEffect(() => (editor ? takeAnchors(id, editor) : undefined), [editor, id]);
  /** The headings as they were saved last, which links go by. */
  const headed = useRef(JSON.stringify(headingsIn(loaded.content)));
  useEffect(() => {
    if (status !== "saved" || !editor || editor.isDestroyed) return;
    const headings = JSON.stringify(headingsIn(editor.getJSON()));
    if (headings !== headed.current) void notebookPlaces.refresh().catch(() => undefined);
    headed.current = headings;
  }, [status, editor]);
  useEffect(() => (editor && !away ? showNotebook(id, insert) : undefined), [editor, away, id, insert]);

  // The same notebook in another window: what is saved there shows here too.
  useEffect(() => {
    if (!editor) return;
    let stopped = false;
    const stop = followWriting(id, saver.at, () => {
      if (saver.behind) return; // both were written in: the save finds out
      void client.notebook(id).then((fresh) => {
        if (stopped || saver.behind || fresh.revision <= saver.at) return;
        takeOver(editor, fresh.content as JSONContent);
        saver.follow(fresh.revision);
        readAgain(editor.getJSON());
        setNotebook(fresh);
        setTitle(fresh.title);
      }, () => undefined);
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [editor, id, saver, readAgain]);

  /** Go to a citation, passage or figure in the document, or show what is behind it. */
  const showAt = useCallback((at: number, beside: boolean) => {
    const now = editorRef.current;
    if (!now) return;
    placed.current = true;
    scrollTo.current = null;
    setPart(beside ? "trail" : "write");
    if (beside) {
      setSide("trail");
      setFolded(false);
    }
    // The writing has to be on screen to be scrolled to.
    requestAnimationFrame(() => {
      if (now.isDestroyed) return;
      // The caret goes after a citation: with the citation itself selected, typing would replace it.
      const node = now.state.doc.nodeAt(at);
      if (node?.isInline) now.commands.setTextSelection(at + 1);
      else if (node && !node.isAtom) now.view.dispatch(now.state.tr.setSelection(TextSelection.near(now.state.doc.resolve(at + 1))));
      else now.commands.setNodeSelection(at);
      if (beside) return;
      setTimeout(() => {
        const element = now.isDestroyed ? null : now.view.nodeDOM(at);
        if (!(element instanceof HTMLElement)) return;
        element.scrollIntoView({ block: "center" });
        element.animate([{ backgroundColor: "var(--hl-yellow)" }, { backgroundColor: "transparent" }], { duration: 2200, easing: "ease-in" });
      }, 60);
    });
  }, []);
  useEffect(
    () =>
      editor
        ? receiveUses(id, (wanted) => {
            const { doc } = editor.state;
            if ("item" in wanted) {
              const item = itemsIn(doc).find(({ anchor }) => anchor === wanted.item);
              return item && showAt(item.pos, false);
            }
            const at = "use" in wanted ? placeOfUse(doc, wanted.use, wanted.paperId) : "link" in wanted ? placeOfHeading(doc, wanted.link) : placeOfBlock(doc, wanted.block);
            if (at === null) setError("link" in wanted ? "That heading is no longer in this notebook." : "That passage is no longer in this notebook.");
            else showAt(at, false);
          })
        : undefined,
    [editor, id, showAt],
  );

  useEffect(() => void editor?.commands.setNumbered(notebook.numbered), [editor, notebook.numbered]);

  const asking = useMemo<AskedFrom>(
    () => ({
      writing: async () => {
        await saver.flush();
        const now = editorRef.current;
        if (!now || !placed.current) return { selection: "", paragraph: "" };
        const { selection, paragraph } = writingAt(now);
        return { selection: selection.slice(0, MOST_ASKED), paragraph: paragraph.slice(0, MOST_ASKED) };
      },
      onOpen,
      hrefOf: (place) => notebookPassageHref(place, id),
      onNotebook: (other) => toNotebook.current(other),
      onInsert: (source, paper) =>
        insert({
          type: "passage",
          paperId: source.paper_id,
          page: source.page_number ?? 1,
          pageEnd: source.page_end,
          quote: source.quote,
          color: null,
          noteId: null,
          noteKind: null,
          note: source.note,
          work: workOf(paper as Parameters<typeof workOf>[0]),
        }),
    }),
    [id, saver, onOpen, insert],
  );

  const cites = useMemo<FormattedCitations>(() => {
    if (!format) return NO_CITATIONS;
    try {
      return formatCitations(citationsIn(sig.doc), works, format, prefs.style);
    } catch {
      return NO_CITATIONS; // the plain form shows instead
    }
  }, [sig, works, format, prefs.style]);
  useEffect(() => citeCopiesAs((attrs) => textOf(citedHtml({ cites, works }, { ...attrs, sourceId: attrs.sourceId ?? null }))), [cites, works]);
  const listed = useMemo(() => cites.references.map(({ paper }) => paper), [cites]);
  const cited = useMemo(() => new Set(citationsIn(sig.doc).map(workKey)), [sig]);
  const view = useMemo(() => ({ ownId: id, numbered: notebook.numbered, cites, works, onOpen, onTrail: (at: number) => showAt(at, true), retractions }), [id, notebook.numbered, cites, works, onOpen, showAt, retractions]);
  const withdrawn = useMemo(() => retractedIn(sig.doc, retractions), [sig, retractions]);
  const question = folderQuestion(folders ?? [], notebook.folder_id)?.text ?? "";
  const about = useMemo(() => ({ ...writing, question }), [writing, question]);

  function related(text: string) {
    setMenu(null);
    setAsked(text);
    setTab("relevant");
    setSide("notes");
    setPart("notes");
    setFolded(false);
  }

  function findElsewhere(words: string) {
    setSifted(words);
    setSide("find");
    setFolded(false);
    if (layout === "pane") setPart("find");
  }

  /** The writing to export, or the selected part of it, whose citations read as they do in the whole. */
  async function exported(pictures: boolean, selected = false, tracked = false): Promise<NotebookExport> {
    const whole = accepted(editor!.getJSON(), { words: tracked });
    const chosen = selected ? { type: "doc", content: (editor!.state.selection.content().content.toJSON() as JSONContent[] | null) ?? [] } : whole;
    const part = selected ? accepted(chosen) : chosen;
    if ([...eachNode(part)].some(({ type }) => type === "notebookLink")) await Promise.all([notebookPlaces.refresh(), notebooks.refresh()]).catch(() => undefined);
    const doc = withLinksAsText(withoutOutlines(part), (attrs) => resolveLink(attrs, notebookPlaces.now(), notebooks.now()).words);
    const drawn: NotebookExport["pictures"] extends ReadonlyMap<infer K, infer V> ? Map<K, V> : never = new Map();
    if (pictures) {
      for (const node of eachNode(doc)) {
        if (node.type === "image") {
          const attrs = node.attrs as ImageAttrs;
          const picture = drawn.has(imageKey(attrs)) ? null : await pictureToExport(attrs.imageId).catch(() => null);
          if (picture) drawn.set(imageKey(attrs), picture);
        }
        if (node.type !== "figure") continue;
        const attrs = node.attrs as FigureAttrs;
        const picture = await drawFigure(attrs).catch(() => null);
        if (picture) drawn.set(figureKey(attrs), picture);
      }
    }
    const written = format ? formatCitations(citationsIn(whole), works, format, prefs.style) : cites;
    const used = new Set(citationsIn(doc).map(workKey));
    return {
      title: selected ? "" : title.trim(),
      doc,
      cites: selected ? { ...written, references: written.references.filter(({ key }) => used.has(key)) } : written,
      works,
      pictures: drawn,
      numbered: notebook.numbered,
      from: selected ? countsBefore(editor!.state.doc, editor!.state.selection.from) : undefined,
    };
  }

  const [suggesting, setSuggesting] = useState(() => keptSuggesting(id));
  useEffect(() => void editor?.commands.setSuggesting(suggesting), [editor, suggesting]);
  function suggest(on: boolean) {
    keepSuggesting(id, on);
    setSuggesting(on);
    setPart("write");
  }
  const [focusing, setFocusing] = useState(false);
  useEffect(() => void editor?.commands.setFocusing(focusing), [editor, focusing]);
  const curly = useSyncExternalStore(curlyQuotes.follow, curlyQuotes.read, curlyQuotes.usual);
  const [laying, setLaying] = useState<LayoutKind | null>(null);
  const [said, setSaid] = useState<string | null>(() => noticeOf(id));
  useEffect(() => {
    if (!noticeOf(id)) return;
    const timer = setTimeout(() => (forgetNotice(id), setSaid(null)), 15_000);
    return () => clearTimeout(timer);
  }, [id]);
  const sayUntil = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (sayUntil.current && clearTimeout(sayUntil.current)), []);
  function say(words: string, ms: number) {
    setSaid(words);
    if (sayUntil.current) clearTimeout(sayUntil.current);
    sayUntil.current = setTimeout(() => setSaid(null), ms);
  }
  /** Runs an export, saying what is being made. */
  async function make(what: string, work: () => Promise<unknown>) {
    setBusy(what);
    setSaid(null);
    try {
      await work();
    } catch (caught) {
      report(caught);
    } finally {
      setBusy(null);
    }
  }
  const named = (extension: string) => fileName(title.trim() || "Notebook", extension);
  const files = (images: Iterable<{ path: string; src: string }>) => Object.fromEntries([...images].map(({ path, src }) => [path, pictureBytes(src)]));

  const downloadWord = () =>
    make("Making the Word document…", async () => {
      await saveWord(await exported(true, false, true), title.trim() || "Notebook");
    });
  const downloadLatex = () =>
    make("Making the LaTeX files…", async () => {
      if (!format) throw new Error("The citation tools are still loading. Try again in a moment.");
      const { toLatex } = await import("@/lib/notebook-latex");
      const project = toLatex(await exported(true), format, prefs.style);
      saveBlob(named("zip"), await zipOf({ ...project.files, ...files(project.images) }));
      if (project.needsXeLatex) say("Downloaded. It has letters that need XeLaTeX: in Overleaf, choose it under Menu, Compiler.", 15_000);
    });
  const downloadMarkdown = () =>
    make("Making the Markdown file…", async () => {
      const what = await exported(true);
      const images = figureFiles(what, "images");
      const text = toMarkdown(what, { links: true, images });
      if (images.size) saveBlob(named("zip"), await zipOf({ [named("md")]: text, ...files(images.values()) }));
      else saveFile(named("md"), text, "text/markdown");
    });
  const printPdf = () =>
    make("Laying out the pages…", async () => {
      const { printDocument, printedMath } = await import("@/lib/print");
      const what = await exported(true);
      await printDocument(what.title || "Notebook", toHtml(what, printedMath), pageOf(what.doc.attrs?.page));
    });
  const copyAs = (kind: "rich" | "latex" | "markdown", selected: boolean) =>
    make("Copying…", async () => {
      const making = async () => {
        const what = await exported(kind === "rich", selected);
        if (kind === "markdown") return { text: toMarkdown(what, { links: true }) };
        if (kind === "latex") return { text: `${(await import("@/lib/notebook-latex")).latexBody(what, prefs.style).body}\n` };
        return { text: toMarkdown(what), html: toHtml(what) };
      };
      await copyLater(making(), kind === "rich");
      say(kind === "latex" ? "Copied as LaTeX. Its keys are those of the .bib file under References only." : "Copied. Paste it into your document.", 5000);
    });
  const exports: Array<MenuItem | "divider"> = [
    ...(withdrawn.length
      ? [
          {
            label: withdrawn.length === 1 ? "1 cited work was retracted" : `${withdrawn.length} cited works were retracted`,
            hint: "Show where it is cited",
            icon: <Warning />,
            onSelect: () => {
              const at = placeOfWork(editor!.state.doc, withdrawn[0]);
              if (at !== null) showAt(at, false);
            },
          },
          "divider" as const,
        ]
      : []),
    { label: "Word", hint: "A .docx, for Word or Google Docs", onSelect: () => void downloadWord() },
    { label: "LaTeX", hint: "A .zip with the text, references and figures, for Overleaf", onSelect: () => void downloadLatex() },
    { label: "Markdown", hint: "For Obsidian or Notion", onSelect: () => void downloadMarkdown() },
    { label: "PDF", hint: inDesktopApp() ? "To print or send" : "Opens the print window: choose Save as PDF", onSelect: () => void printPdf() },
    "divider",
    { label: "Copy all", hint: "With citations and figures, to paste into Google Docs or Word", icon: <Copy />, onSelect: () => void copyAs("rich", false) },
    {
      label: "References only",
      hint: "In your style, or as BibTeX or RIS",
      icon: <QuoteIcon />,
      disabled: !cites.references.length,
      onSelect: () => setListing(true),
    },
  ];
  const picker = useRef<HTMLInputElement>(null);
  function stopSourcing() {
    if (sought && sought !== "nothing") awaited.current.delete(sought.end);
    setSought(null);
  }
  function findSource() {
    const sentence = editor && sentenceAt(editor);
    stopSourcing();
    if (!sentence) return setSought("nothing");
    const end = { at: sentence.end };
    awaited.current.add(end);
    setSought({ key: `${sentence.end} ${sentence.text}`, text: sentence.text, end });
  }
  async function citePassage(passage: ConnectedPassage) {
    const paper = libraryPapers.now()?.find(({ id }) => id === passage.paper_id) ?? (await client.paper(passage.paper_id));
    if (!editor || editor.isDestroyed || !sought || sought === "nothing") return;
    const page = passage.page_number;
    const pageEnd = passage.page_end && passage.page_end !== page ? passage.page_end : null;
    citeSentence(editor, citationNode({ paperId: paper.id, page, pageEnd, quote: passage.quote, work: workOf(paper) }), sought.end.at);
    placed.current = true;
  }
  const inserting = { onPicture: () => picker.current?.click(), onMath: () => setMath({ latex: "", at: null, block: false }), onSource: findSource, onFootnote: addFootnote, onEvidence: () => setTabling(true), onSymbols: () => setLaying("symbols"), onPaperOutline: () => setLaying("outline") };
  function addFootnote() {
    const at = editor!.state.selection.from;
    editor!.chain().insertContentAt(at, { type: "footnote", attrs: { text: "" } }).run();
    if (editor!.state.doc.nodeAt(at)?.type.name === "footnote") setFootnote(at);
  }
  async function findAnswers(table: number, rows: EvidenceRow[]) {
    if (!editor) return;
    const progress = (done: number) => setBusy(`Finding answers: ${done} of ${rows.length} ${rows.length === 1 ? "paper" : "papers"}`);
    progress(0);
    setSaid(null);
    setError(null);
    const { filled, error } = await fillEvidence(editor, table, rows, {
      ask: (row) => client.findEvidence(row.paper_id, row.questions),
      workOf: (paperId) => workOf(libraryPapers.now()?.find(({ id }) => id === paperId) as Parameters<typeof workOf>[0]),
      onProgress: progress,
    });
    setBusy(null);
    if (error) setError(`Some cells could not be filled: ${error}`);
    const asked = rows.reduce((sum, { questions }) => sum + questions.length, 0);
    say(`Found ${filled} of ${asked} ${asked === 1 ? "answer" : "answers"}.`, 8000);
  }
  const keys = `${commandKey()}${commandKey() === "⌘" ? "" : "+"}`;
  const { bar, icons, inRow, fitting } = useBarRoom(layout);
  // Those used most first: they are the last to go into the menu.
  const inBar: BarAction[] = [
    { short: "Outline", label: outlined ? "Hide the outline" : "Show the outline", icon: <OutlineIcon />, checked: outlined, onSelect: () => (setOutlined(!outlined), setPart("write")) },
    ...actions,
    { short: "Move", label: "Move to a folder", icon: <FolderIcon />, onSelect: () => setMoving(true) },
    { short: "Record", label: "Record of how it was written", hint: "Sources, your notes and AI use, for an advisor", icon: <DocIcon />, onSelect: () => setRecording(editor!.getJSON()) },
  ];
  const fits = fitting(inBar);
  const items: Array<MenuItem | "divider"> = [
    { label: "Find and replace", hint: `${keys}F in the writing`, icon: <FindIcon />, onSelect: () => (setPart("write"), setFinding({ words: "" })) },
    ...(inBar.length > fits ? [...inBar.slice(fits), "divider" as const] : []),
    ...(notebook.folder_id
      ? [{ label: "Show the research question", checked: notebook.pin_question, onSelect: () => void change({ pin_question: !notebook.pin_question }) }]
      : []),
    { label: "Page setup", hint: "Font, paper, columns, section and line numbers, authors", icon: <PageIcon />, onSelect: () => setLaying("page") },
    { label: "Word count", hint: "Of each section, with limits you can set", onSelect: () => setLaying("count") },
    { label: "Suggest edits", hint: "Marks what you change, to accept or reject later", checked: suggesting, onSelect: () => suggest(!suggesting) },
    { label: "Focus on one paragraph", hint: "The rest is dimmed while you write", checked: focusing, onSelect: () => (setFocusing(!focusing), setPart("write")) },
    { label: "Curly quotes and dashes", hint: "As you type: “ ” ’ – …", checked: curly, onSelect: () => curlyQuotes.set(!curly) },
    { label: "Number figures, tables and equations", checked: notebook.numbered, onSelect: () => void change({ numbered: !notebook.numbered }) },
    {
      label: "Duplicate",
      icon: <Copy />,
      onSelect: () =>
        void saver
          .flush()
          .then(() => client.duplicateNotebook(id))
          .then((made) => {
            notebooks.set((all) => [made, ...(all ?? [])]);
            showNotebookHere(made.id);
          })
          .catch(report),
    },
    ...(commented.comments.length || writing.selection
      ? [{ label: "Comments", hint: "All of them, the resolved ones too", icon: <CommentIcon />, onSelect: () => setListingComments(selectedWords(editor!)) }]
      : []),
    { label: "Share for comments", hint: "A link to read this notebook and comment on it", icon: <LinkIcon />, onSelect: () => setSharing(true) },
    { label: "Version history", hint: "What was written before, to read or restore", icon: <ClockIcon />, onSelect: () => void openHistory() },
    { label: "Send feedback", hint: "Report a bug or tell us what is missing", icon: <FeedbackIcon />, onSelect: () => openFeedback() },
    "divider",
    { label: "Delete notebook", icon: <Trash />, danger: true, onSelect: () => void remove() },
  ];

  const tools = (
    <>
      {inBar.slice(0, fits).map((action) => (
        <button
          key={action.short}
          type="button"
          className={`barButton nbTool ${action.plain ? "plain" : ""} ${action.checked ? "on" : ""}`}
          aria-label={action.label}
          aria-pressed={action.checked}
          title={action.hint ? `${action.label}. ${action.hint}` : action.label}
          onClick={action.onSelect}
        >
          {(icons || action.plain) && action.icon}
          {!action.plain && <span>{action.short}</span>}
        </button>
      ))}
      <Menu
        label="Export this notebook"
        buttonClassName="barButton nbTool plain"
        title="Export"
        button={<Download />}
        align="end"
        disabled={!!busy}
        items={exports}
      />
    </>
  );
  const parts = (
    <div className="nbParts" role="tablist" aria-label="Notebook">
      {(
        [
          // The only symbol among the words stands at the edge.
          ["find", BESIDE.find],
          ["write", "Write"],
          ...Object.entries(BESIDE).filter(([value]) => value !== "find"),
        ] as Array<[NotebookPart, string]>
      ).map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={part === value}
          onClick={() => setPart(value)}
          // A note is carried to the writing over this tab.
          onDragEnter={() => value === "write" && setPart("write")}
          {...iconTab(label)}
        >
          {TAB_ICONS[label] ?? label}
        </button>
      ))}
    </div>
  );

  const showsQuestion = notebook.pin_question && notebook.folder_id && !(layout === "pane" && readingFolder === notebook.folder_id);
  const notesPanel = (
    <NotesPanel
      notebookId={id}
      folderId={notebook.folder_id}
      onMove={() => setMoving(true)}
      used={used}
      pins={pins}
      tab={tab}
      onTab={setTab}
      writing={about}
      asked={asked}
      onAsked={setAsked}
      onInsert={(note, paper) => insert(noteClip(note, workOf(paper as Parameters<typeof workOf>[0])))}
      claim={claim}
      onOutline={(note, paper, side) => {
        const outline = editor && outlineNear(editor.state.doc, placed.current ? editor.state.selection.from : 0);
        if (!outline) return;
        addToOutline(editor, outline.pos, side, clipNodes(noteClip(note, workOf(paper as Parameters<typeof workOf>[0])), paperList.current));
        say(`Added under ${SIDES[side]}.`, 4000);
      }}
      onOpen={onOpen}
      onError={report}
    />
  );
  const findPanel = (
    <NotebookFind
      notebookId={id}
      folderId={notebook.folder_id}
      text={sifted}
      onText={setSifted}
      writing={about}
      revision={saver.at}
      onInsert={insert}
      onCite={(cited) => {
        const sentence = placed.current && editor && sentenceAt(editor);
        if (!sentence) return insert({ type: "citation", ...cited });
        setPart("write");
        citeSentence(editor, citationNode(cited), sentence.end);
      }}
      onOpen={onOpen}
      onNotebook={(notebookId, block) => {
        goToUse({ notebookId, block });
        if (notebookId !== id) showNotebookHere(notebookId);
      }}
      onReplace={(words) => {
        setPart("write");
        setFinding({ words });
      }}
      onAsk={(question) => {
        setSent(question);
        setSide("ask");
        setFolded(false);
        if (layout === "pane") setPart("ask");
      }}
    />
  );
  const figuresPanel = <FiguresPanel folderId={notebook.folder_id} cited={cited} onInsert={insert} onOpen={onOpen} onError={report} />;
  const referencesPanel = <ReferencesPanel folderId={notebook.folder_id} cited={cited} onInsert={insert} onOpen={onOpen} onError={report} />;

  const trailPanel = (
    <TrailPanel
      notebookId={id}
      trail={trail}
      works={works}
      onOpen={onOpen}
      onUse={(use, paperId) => {
        goToUse({ notebookId: use.notebook_id, paperId, use });
        if (use.notebook_id === id) return;
        showNotebookHere(use.notebook_id);
      }}
      onLinked={({ notebook_id, block }) => {
        goToUse({ notebookId: notebook_id, block });
        showNotebookHere(notebook_id);
      }}
    />
  );

  const showsAsk = layout === "page" ? side === "ask" && !folded : part === "ask";
  // Made the first time it is opened and then only hidden: an answer being written goes on.
  const [askOpened, setAskOpened] = useState(showsAsk);
  if (showsAsk && !askOpened) setAskOpened(true);
  const selected = writing.selection;
  const askPanel = askOpened && (
    <div className="nbAsk" hidden={!showsAsk}>
      <ListChat
        path={`notebooks/${id}`}
        open={showsAsk}
        papers={papers ?? NO_PAPERS}
        notebook={asking}
        sent={sent}
        onSent={() => setSent(null)}
        intro="Ask about the papers, notes and notebooks of this research. It finds what bears on your question, links every claim to its passage and asks what you may have missed. The writing stays yours: it doesn’t write or change your notebook."
        sees={selected ? `About “${selected.length > 40 ? `${selected.slice(0, 40).trimEnd()}…` : selected}”` : "Sees this notebook and where you are in it."}
        starters={words ? WRITING_STARTERS : question ? QUESTION_STARTERS : BLANK_STARTERS}
        onShowPaper={(paperId) => onOpen({ paperId, page: null, quote: null })}
        onAdded={() => void libraryPapers.refresh().catch(() => undefined)}
      />
    </div>
  );

  async function openHistory() {
    await saver.flush();
    setHistory(editor!.getJSON());
  }
  async function restore(version: NotebookVersion) {
    await saver.flush();
    if (saver.behind) throw new Error("What is written now has to be saved first. Try again when it says Saved.");
    const restored = await client.restoreNotebookVersion(id, version.id, saver.at);
    takeOver(editor!, restored.content as JSONContent);
    saver.follow(restored.revision);
    readAgain(editor!.getJSON());
    setNotebook(restored);
    changeNotebook(restored);
    announceWriting(id, restored.revision);
    refreshUses();
    refreshLinks();
    setHistory(null);
    setPart("write");
    say("Restored. What was here before is in Version history.", 8000);
  }
  async function remove() {
    await saver.flush();
    // Deleted now, the last words would be in no version and not in the trash.
    if (saver.behind) return report(new Error("What is written here has to be saved before the notebook can be deleted. Try again when it says Saved."));
    await trashNotebook({ ...notebook, title }, true).then(gone, report);
  }

  function gone() {
    forgetWriting(id);
    if (onDeleted) onDeleted();
    else if (onGone) onGone();
    else router.push(notebook.folder_id ? `/?folder=${notebook.folder_id}` : "/");
  }

  return (
    <NotebookProvider value={view}>
      <div className={`notebook ${layout} part-${part}`}>
        <header className="nbBar" ref={bar}>
          {lead}
          <NotebookPicker folderId={notebook.folder_id} current={id} open={switching} onOpen={setSwitching} label="Go to another notebook" className="nbSwitch" onChoose={showNotebookHere} onError={report}>
            <NotebookIcon />
            <span>{title.trim() || "Untitled notebook"}</span>
          </NotebookPicker>
          <span className="nbStatus" role="status" title={busy ?? said ?? SAID[status]}>
            {busy ?? said ?? SAID[status]}
          </span>
          {status === "failed" && (
            <button type="button" className="textButton" onClick={() => void saver.flush()}>
              Try now
            </button>
          )}
          <button type="button" className={`nbWords ${most && words > most ? "over" : ""}`} title="Words in each section" onClick={() => setLaying("count")}>
            {words.toLocaleString("en-US")}
            {most ? ` of ${most.toLocaleString("en-US")}` : ""} words
          </button>
          {!inRow && tools}
          {layout === "page" && (
            <button
              type="button"
              className={`iconButton ${folded ? "" : "on"}`}
              aria-label="Notes, references and questions"
              aria-expanded={!folded}
              title={folded ? "Show your notes beside the writing" : "Hide the notes, to only write"}
              onClick={() => setFolded(!folded)}
            >
              <SidebarRight />
            </button>
          )}
          <Menu label="Notebook options" buttonClassName="iconButton" button={<More />} align="end" items={items} />
          {end}
        </header>
        {layout === "pane" && (
          <div className="nbPartsRow">
            {parts}
            {inRow && <div className="nbTools">{tools}</div>}
          </div>
        )}
        {error && (
          <p className="error nbError" role="alert">
            {error}{" "}
            <button type="button" className="textButton" onClick={() => setError(null)}>
              Dismiss
            </button>
          </p>
        )}
        {(status === "changed" || apart) && (
          <ChangedElsewhere
            onKeepBoth={async () => {
              const mine = apart ?? editor!.getJSON();
              const copyOf = await client.createNotebook(`${title.trim() || "Untitled notebook"} (this browser’s version)`, notebook.folder_id);
              await client.saveNotebook(copyOf.id, mine, copyOf.revision);
              void notebooks.refresh().catch(() => undefined);
              forgetWriting(id);
              setApart(null);
              if (!apart) onReload();
            }}
            onDrop={() => {
              forgetWriting(id);
              setApart(null);
              if (!apart) onReload();
            }}
            onError={report}
          />
        )}
        {status === "deleted" && (
          <DeletedElsewhere
            onKeep={async () => {
              const made = await client.createNotebook(title.trim() || "Untitled notebook", null);
              await client.saveNotebook(made.id, editor!.getJSON(), made.revision);
              void notebooks.refresh().catch(() => undefined);
              forgetWriting(id);
              showNotebookHere(made.id);
            }}
            onDrop={gone}
            onError={report}
          />
        )}
        <div
          className="nbBody"
          // A file that is dropped beside the writing would otherwise be opened in place of the app.
          onDragOver={(event) => event.dataTransfer.types.includes("Files") && event.preventDefault()}
          onDrop={(event) => {
            const files = [...event.dataTransfer.files];
            if (event.defaultPrevented || !files.length) return;
            event.preventDefault();
            setPart("write");
            void addPictures(files, editor?.state.doc.content.size);
          }}
        >
          {editor && outlined && <Outline editor={editor} scroller={scroller} hasReferences={!!cites.references.length} referencesId={`references-${id}`} onClose={() => setOutlined(false)} />}
          <div className="nbMain">
            {editor && <Toolbar editor={editor} tools={inserting} onLink={() => setLinking(true)} onRelated={related} onAnswers={setAnswering} />}
            {editor && <ReviewBar editor={editor} onStop={() => suggest(false)} />}
            {editor && finding && <FindBar key={finding.words} editor={editor} words={finding.words} onElsewhere={findElsewhere} onClose={() => setFinding(null)} />}
            {sought && (
              <div className="nbSources" onKeyDown={(event) => event.key === "Escape" && stopSourcing()}>
                {sought === "nothing" ? (
                  <p className="hint" role="status">
                    Write a sentence first, or select one, then look for its source.{" "}
                    <button type="button" className="textButton" onClick={stopSourcing}>
                      Close
                    </button>
                  </p>
                ) : (
                  <SourceFinder key={sought.key} claim={sought.text} folderId={notebook.folder_id} onCite={citePassage} onClose={stopSourcing} />
                )}
              </div>
            )}
            <div ref={scroller} className="nbScroll" onScroll={keepSoon} onMouseDown={(event) => event.target === event.currentTarget && editor && setTimeout(() => editor.commands.focus("end"), 0)}>
              {editor && <BlockHandle editor={editor} scroller={scroller} />}
              <div className="nbSheet">
                {showsQuestion && <ResearchQuestion folderId={notebook.folder_id} place="notebook" />}
                <textarea
                  className="nbTitle"
                  aria-label="Notebook title"
                  placeholder="Untitled notebook"
                  rows={1}
                  maxLength={300}
                  value={title}
                  onChange={(event) => setTitle(event.target.value.replace(/\n/g, " "))}
                  onBlur={() => rename(title)}
                  // A figure let go of here would leave its citation in the name.
                  onDrop={(event) => event.dataTransfer.types.includes("text/html") && event.preventDefault()}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    if (!editor) return;
                    editor.commands.setTextSelection(0);
                    editor.view.focus(); // at once: what is typed next belongs to the writing
                  }}
                />
                {editor && <PagedWriting editor={editor} />}
                {editor && (
                  <FootnoteList
                    editor={editor}
                    onOpen={(at) => {
                      showAt(at, false);
                      setFootnote(at);
                    }}
                  />
                )}
                {(!!cites.references.length || styleError) && (
                  <section className="nbReferences" aria-labelledby={`references-${id}`}>
                    <header>
                      <h2 id={`references-${id}`}>References</h2>
                      <StyleSelect />
                    </header>
                    {styleError && <p className="error">{styleError}</p>}
                    <ol>
                      {cites.references.map((entry) => (
                        <li key={entry.key} className={entry.label ? "numbered" : ""}>
                          {entry.label && <span>{entry.label}</span>}
                          <span dangerouslySetInnerHTML={{ __html: entry.html }} />
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
              </div>
            </div>
          </div>
          {layout === "page" ? (
            <aside className="nbSide" aria-label="Notes, references and questions" hidden={folded}>
              <SideHandle side="notebook" />
              <div className="nbParts" role="tablist" aria-label="Beside your writing">
                {(Object.keys(BESIDE) as Beside[]).map((value) => (
                  <button key={value} type="button" role="tab" aria-selected={side === value} onClick={() => setSide(value)} {...iconTab(BESIDE[value])}>
                    {TAB_ICONS[BESIDE[value]] ?? BESIDE[value]}
                  </button>
                ))}
              </div>
              {side === "references" && referencesPanel}
              {side === "figures" && figuresPanel}
              {side === "notes" && notesPanel}
              {side === "find" && findPanel}
              {side === "trail" && trailPanel}
              {askPanel}
            </aside>
          ) : (
            (part !== "write" || askOpened) && (
              <div className="nbSide" hidden={part === "write"}>
                {part === "notes" && notesPanel}
                {part === "find" && findPanel}
                {part === "references" && referencesPanel}
                {part === "figures" && figuresPanel}
                {part === "trail" && trailPanel}
                {askPanel}
              </div>
            )
          )}
        </div>
      </div>
      <input
        ref={picker}
        type="file"
        accept={PICTURE_TYPES.join(",")}
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) void addPictures(files);
        }}
      />
      {editor && thread.open && (
        <CommentBox
          key={thread.open.id}
          editor={editor}
          {...thread.open}
          thread={threadsOf(commented.comments).find(({ first }) => first.id === thread.open?.id) ?? null}
          onSend={commented.send}
          onResolve={() => commented.resolve(thread.open!.id, true)}
          onDelete={commented.remove}
          onClose={thread.close}
        />
      )}
      {sharing && <ShareDialog notebookId={id} title={title} onClose={() => setSharing(false)} />}
      {editor && listingComments !== null && (
        <CommentsDialog
          editor={editor}
          comments={commented.comments}
          selected={listingComments}
          onStart={() => {
            setListingComments(null);
            setPart("write");
            requestAnimationFrame(() => thread.start(placeAt(editor.state.doc, editor.state.selection)));
          }}
          onShow={(wanted) => {
            const range = rangeOf(editor.state, wanted);
            setListingComments(null);
            if (!range) return;
            setPart("write");
            setTimeout(() => {
              editor.commands.setTextSelection(range.from);
              const { node } = editor.view.domAtPos(range.from);
              (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "center" });
              thread.show(wanted, true);
            }, 60);
          }}
          onResolve={commented.resolve}
          onDelete={commented.remove}
          onClose={() => setListingComments(null)}
        />
      )}
      {editor && <LinkMenu editor={editor} notebookId={id} folderId={notebook.folder_id} />}
      {editor && <SlashMenu editor={editor} tools={inserting} />}
      {editor && <CiteMenu editor={editor} numbered={notebook.numbered} folderId={notebook.folder_id} onAddSource={(query, at) => setSource({ query, at })} />}
      {menu && (
        <SelectionMenu
          {...menu}
          onRelated={() => related(menu.text)}
          onSource={() => {
            setMenu(null);
            findSource();
          }}
          onComment={() => {
            setMenu(null);
            if (editor) thread.start(placeAt(editor.state.doc, editor.state.selection));
          }}
          onCopy={(cut) => {
            setMenu(null);
            editor?.commands.focus();
            document.execCommand(cut ? "cut" : "copy");
          }}
          onCopyAs={(kind) => {
            setMenu(null);
            void copyAs(kind, true);
          }}
          onClose={() => setMenu(null)}
        />
      )}
      {laying && editor && <LayoutDialog kind={laying} editor={editor} onClose={() => setLaying(null)} />}
      {footnote !== null && editor && <FootnoteEditor key={footnote} editor={editor} at={footnote} onClose={closeFootnote} />}
      {answer && editor && <AnswerCard key={`${answer.pos} ${answer.byKey}`} {...answer} editor={editor} onFind={setAnswering} onClose={closeAnswer} />}
      {tabling && editor && (
        <EvidenceDialog
          folderId={notebook.folder_id}
          onClose={() => setTabling(false)}
          onInsert={(table) => {
            setTabling(false);
            insertBlocks(editor, [table], editor.state.selection.to);
            enterTable(editor, editor.state.selection.to);
          }}
        />
      )}
      {answering !== null && editor && (
        <FindAnswersDialog
          editor={editor}
          table={answering}
          busy={!!busy}
          onClose={() => setAnswering(null)}
          onStart={(rows) => {
            setAnswering(null);
            void findAnswers(answering, rows);
          }}
        />
      )}
      {math && (
        <EquationBuilder
          key={`${math.at}`}
          initial={math.latex}
          onClose={() => setMath(null)}
          onInsert={(markdown) => {
            const block = markdown.startsWith("$$");
            const node = { type: block ? "blockMath" : "inlineMath", attrs: { latex: markdown.replace(/^\$+\s*|\s*\$+$/g, "") } };
            const now = editor!;
            const at = math.at;
            if (at === null) now.chain().focus().insertContent(node).run();
            else if (block === math.block) now.chain().focus().insertContentAt({ from: at, to: at + 1 }, node).run();
            else now.chain().focus().insertContentAt({ from: at, to: at + 1 }, block ? node : { type: "paragraph", content: [node] }).run();
          }}
        />
      )}
      {linking && editor && <LinkDialog editor={editor} onClose={() => setLinking(false)} />}
      {source && (
        <OutsideSourceDialog
          query={source.query}
          onClose={() => {
            setSource(null);
            editor?.commands.focus();
          }}
          onSave={(saved) => {
            outsideSources.set((all) => [saved, ...(all ?? [])]);
            editor?.chain().focus().deleteRange(source.at).run();
            if (editor) insertClip(editor, { type: "citation", sourceId: saved.id, work: workOf(saved) }, [], source.at.from);
            setSource(null);
          }}
        />
      )}
      {listing && (
        <Dialog title={`References: ${title.trim() || "Untitled notebook"}`} className="referencesDialog" onClose={() => setListing(false)}>
          <ReferenceList name={`${title.trim() || "Notebook"} references`} papers={listed} inOrder />
        </Dialog>
      )}
      {moving && (
        <MoveDialog
          what={`“${title.trim() || "Untitled notebook"}”`}
          from={notebook.folder_id}
          folders={folders ?? []}
          onClose={() => setMoving(false)}
          onMove={(folder_id) => void change({ folder_id })}
        />
      )}
      {recording && (
        <RecordDialog
          notebook={{ ...notebook, title }}
          doc={recording}
          works={works}
          onWord={(record) => saveWord(record, record.title)}
          onClose={() => setRecording(null)}
        />
      )}
      {history && editor && (
        <NotebookVersions
          notebookId={id}
          title={title.trim() || "Untitled notebook"}
          now={history}
          view={view}
          onClose={() => setHistory(null)}
          onRestore={restore}
        />
      )}
    </NotebookProvider>
  );
}

const SUGGESTING = "intuitread.notebook.suggesting";
const suggestingIn = (): string[] => {
  try {
    const held: unknown = JSON.parse(window.localStorage.getItem(SUGGESTING) ?? "[]");
    return Array.isArray(held) ? held.filter((each) => typeof each === "string") : [];
  } catch {
    return []; // storage is blocked, or not ours
  }
};
const keptSuggesting = (id: string) => suggestingIn().includes(id);
function keepSuggesting(id: string, on: boolean): void {
  try {
    window.localStorage.setItem(SUGGESTING, JSON.stringify([...suggestingIn().filter((each) => each !== id), ...(on ? [id] : [])].slice(-100)));
  } catch {
    // storage is blocked
  }
}

const SAID: Record<SaveStatus, string> = {
  saved: "Saved",
  unsaved: "Saving…",
  saving: "Saving…",
  failed: "Not saved yet. Your writing is kept in this browser.",
  changed: "Not saved",
  deleted: "Not saved",
};

function DeletedElsewhere({ onKeep, onDrop, onError }: { onKeep: () => Promise<void>; onDrop: () => void; onError: (caught: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="nbChanged" role="alert">
      <p>This notebook was deleted in another window. What is written here isn’t saved any more.</p>
      <button
        type="button"
        className="button small primary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          onKeep().catch(onError).finally(() => setBusy(false));
        }}
      >
        Save it as a new notebook
      </button>
      <button type="button" className="button small" disabled={busy} onClick={onDrop}>
        Close it
      </button>
    </div>
  );
}

function ChangedElsewhere({ onKeepBoth, onDrop, onError }: { onKeepBoth: () => Promise<void>; onDrop: () => void; onError: (caught: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="nbChanged" role="alert">
      <p>This notebook was also changed in another window, and what you wrote here isn’t in that version.</p>
      <button
        type="button"
        className="button small primary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          onKeepBoth().catch(onError).finally(() => setBusy(false));
        }}
      >
        Keep both
      </button>
      <button type="button" className="button small" disabled={busy} onClick={onDrop} title="What was only written in this window is lost">
        Use the other version
      </button>
    </div>
  );
}

/** On a right click on selected words. */
function SelectionMenu({
  x,
  y,
  onRelated,
  onSource,
  onComment,
  onCopy,
  onCopyAs,
  onClose,
}: {
  x: number;
  y: number;
  onRelated: () => void;
  onSource: () => void;
  onComment: () => void;
  onCopy: (cut: boolean) => void;
  /** For another app: `rich` is for Google Docs and Word. */
  onCopyAs: (kind: "rich" | "latex" | "markdown") => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector("button")?.focus({ preventScroll: true });
    const onDown = (event: PointerEvent) => !root.current?.contains(event.target as Node) && onClose();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onClose, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);
  return (
    <div className="menuList nbContextMenu" role="menu" ref={root} style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 300) }}>
      <button type="button" role="menuitem" className="menuItem" onClick={onRelated}>
        <Search /> <span className="menuText">Find related thoughts</span>
      </button>
      <button type="button" role="menuitem" className="menuItem" onClick={onSource}>
        <QuoteIcon /> <span className="menuText">Find a source</span>
      </button>
      <button type="button" role="menuitem" className="menuItem" onClick={onComment}>
        <CommentIcon /> <span className="menuText">Comment</span>
      </button>
      <div className="menuSeparator" role="separator" />
      <button type="button" role="menuitem" className="menuItem" onClick={() => onCopy(true)}>
        <Trash /> <span className="menuText">Cut</span>
      </button>
      <button type="button" role="menuitem" className="menuItem" onClick={() => onCopy(false)}>
        <Copy /> <span className="menuText">Copy</span>
      </button>
      <div className="menuSeparator" role="separator" />
      {(
        [
          ["rich", "Copy with citations"],
          ["latex", "Copy as LaTeX"],
          ["markdown", "Copy as Markdown"],
        ] as const
      ).map(([kind, label]) => (
        <button key={kind} type="button" role="menuitem" className="menuItem" onClick={() => onCopyAs(kind)}>
          <QuoteIcon /> <span className="menuText">{label}</span>
        </button>
      ))}
    </div>
  );
}

const selectedWords = ({ state: { doc, selection } }: Editor) => doc.textBetween(selection.from, selection.to, " ", " ").trim();

async function saveWord(what: NotebookExport, name: string): Promise<void> {
  const { toWord } = await import("@/lib/notebook-word");
  saveBlob(fileName(name, "docx"), await toWord(what));
}

function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const before = (editor.getAttributes("link").href as string | undefined) ?? "";
  const [address, setAddress] = useState(before);
  return (
    <Dialog title="Link" onClose={onClose}>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          const typed = address.trim();
          const href = /^(https?:\/\/|mailto:)/i.test(typed) ? typed : `https://${typed}`;
          const chain = editor.chain().focus().extendMarkRange("link");
          if (!typed) chain.unsetLink().run();
          else if (editor.state.selection.empty && !before) chain.insertContent({ type: "text", text: typed, marks: [{ type: "link", attrs: { href } }] }).run();
          else chain.setLink({ href }).run();
          onClose();
        }}
      >
        <label className="wide">
          <span>Web address</span>
          <input autoFocus value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://…" spellCheck={false} />
          <small>To cite a website in your reference list, type @ instead.</small>
        </label>
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary">
            {before && !address.trim() ? "Remove the link" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
