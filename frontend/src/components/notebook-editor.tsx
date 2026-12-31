"use client";

import { Placeholder } from "@tiptap/extensions";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { client, type Notebook, type NotebookSummary } from "@/lib/api";
import { useCitePrefs } from "@/lib/cite-prefs";
import { folderPath } from "@/lib/folder-path";
import { citationsIn, citedSignature, formatCitations, NO_CITATIONS, textOf, workKey, type FormattedCitations } from "@/lib/notebook-citations";
import { noteClip, readClip, receiveClips, workOf, type Clip } from "@/lib/notebook-clips";
import { handDraft } from "@/lib/notebook-draft";
import { insertClip, takeOver, writingAt } from "@/lib/notebook-edit";
import { drawFigure } from "@/lib/notebook-figures";
import { citedHtml, figureFiles, figureKey, toHtml, toMarkdown, type NotebookExport } from "@/lib/notebook-export";
import { NOTHING_WRITTEN, type Writing } from "@/lib/notebook-notes";
import { forgetPlace, keepPlace, readPlace, scrollPlace, scrollToPlace, type NotebookPlace } from "@/lib/notebook-place";
import { citeCopiesAs, countWords, eachNode, notebookSchema, usedNotes, type FigureAttrs } from "@/lib/notebook-schema";
import { forgetWriting, lastSave, NotebookSaver, unsavedWriting, type SaveStatus } from "@/lib/notebook-saver";
import { changeNotebook, folders as folderStore, libraryPapers, notebooks, outsideSources, refreshUses, setCurrentNotebook, usePins, useWorks } from "@/lib/notebook-store";
import { NO_TRAIL, goToUse, placeOfUse, receiveUses, trailAt } from "@/lib/notebook-trail";
import { followWriting, showNotebook } from "@/lib/notebook-windows";
import { notebookPassageHref } from "@/lib/passage-link";
import { folderQuestion } from "@/lib/research-topic";
import { copyLater } from "@/lib/copy";
import { fileName, pictureBytes, saveBlob, saveFile, zipOf } from "@/lib/save-file";
import { isAlone, leaveTo } from "@/lib/windows";
import { useFormatter, StyleSelect } from "./cite-tools";
import { Dialog } from "./dialog";
import { ChevronDown, Copy, DocIcon, Download, FolderIcon, LinkIcon, ListIcon, More, NumbersIcon, QuoteIcon, Search, TableIcon, Trash } from "./icons";
import { laterComponent } from "@/lib/later";
import { Menu, type MenuItem } from "./menu";
import { CiteMenu } from "./notebook-cite-menu";
import { CitationWithView, FigureWithView, NotebookProvider, PassageWithView, type Place } from "./notebook-nodes";
import { ListChat, type AskedFrom } from "./list-chat";
import { NotesPanel, type NotesTab } from "./notebook-notes";
import { ReferencesPanel } from "./notebook-references";
import { TrailPanel } from "./notebook-trail";
import { RecordDialog } from "./notebook-record";
import { OutsideSourceDialog } from "./outside-source";
import { ReferenceList } from "./reference-list";
import { ResearchQuestion } from "./research-question";

const EquationBuilder = laterComponent(() => import("./equation-builder").then((code) => code.EquationBuilder));

/** Writing is still for this long before the notes that go with it are looked up. */
const PAUSE_MS = 1200;
/** Characters of a selection or paragraph that go with a question. */
const MOST_ASKED = 8000;

const NO_PAPERS: [] = [];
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
type Beside = "notes" | "references" | "trail" | "ask";

const BESIDE: Record<Beside, string> = { notes: "Notes", references: "References", trail: "Trail", ask: "Ask" };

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
        setCurrentNotebook(id);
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
            Choose another
          </button>
        ) : (
          <Link className="button" href="/?view=notebooks">
            Back to your notebooks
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

interface EditorProps {
  id: string;
  /** Alone on a page with the notes beside it, or in a panel beside a paper, one part at a time. */
  layout: "page" | "pane";
  onOpen: (place: Place) => void;
  /** Above everything: the way back, or the choice of notebook. */
  lead: React.ReactNode;
  /** Beside the options, for what can be done with the page or panel itself. */
  tools?: React.ReactNode;
  /** Kept, but not on screen. */
  away?: boolean;
  /** After the notebook is deleted. */
  onDeleted?: () => void;
  /** After the notebook is deleted, or was not found. */
  onGone?: () => void;
  /** The folder of the paper beside it, whose question the reader shows already. */
  readingFolder?: string | null;
}

function LoadedNotebook({ loaded, layout, onOpen, lead, tools, away = false, onDeleted, onGone, readingFolder, onReload }: Omit<EditorProps, "id"> & { loaded: Loaded; onReload: () => void }) {
  const router = useRouter();
  /** To another page, which a notebook in its own window leaves to another window. */
  const go = useCallback((href: string) => void (leaveTo(href) || router.push(href)), [router]);
  const { id } = loaded.notebook;
  const [notebook, setNotebook] = useState<NotebookSummary>(loaded.notebook);
  const [title, setTitle] = useState(loaded.notebook.title);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [words, setWords] = useState(() => countWords(loaded.content));
  const [apart, setApart] = useState(loaded.apart);
  const [error, setError] = useState<string | null>(null);
  // Everything opens as it was left in this browser.
  const [left] = useState(() => readPlace(id));
  const [part, setPart] = useState<NotebookPart>(left.part ?? "write");
  const [side, setSide] = useState<Beside>(left.side ?? "notes");
  const [tab, setTab] = useState<NotesTab>(left.tab ?? "all");
  useEffect(() => keepPlace(id, layout === "pane" ? { part, tab } : { side, tab }), [id, layout, part, side, tab]);
  const [asked, setAsked] = useState<string | null>(null);
  const [writing, setWriting] = useState<Omit<Writing, "question">>(NOTHING_WRITTEN);
  const [used, setUsed] = useState(() => usedNotes(loaded.content));
  const [math, setMath] = useState<{ latex: string; at: number | null; block: boolean } | null>(null);
  const [linking, setLinking] = useState(false);
  const [source, setSource] = useState<{ query: string; at: { from: number; to: number } } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  const [ending, setEnding] = useState(false);
  // The writing that a record is being made of.
  const [recording, setRecording] = useState<JSONContent | null>(null);
  const [moving, setMoving] = useState(false);
  const [listing, setListing] = useState(false);
  const works = useWorks();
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

  const pause = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [trail, setTrail] = useState(NO_TRAIL);
  const follow = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sig, setSig] = useState(() => ({ text: citedSignature(loaded.content), doc: loaded.content }));
  const read = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readAgain = useCallback((doc: JSONContent) => {
    setUsed(usedNotes(doc));
    setWords(countWords(doc));
    const text = citedSignature(doc);
    setSig((now) => (now.text === text ? now : { text, doc }));
  }, []);

  const editorRef = useRef<Editor | null>(null);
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
        onMath: (latex, at, block) => setMath({ latex, at, block }),
      }),
      Placeholder.configure({ placeholder: "Write here. Type @ to cite a paper, or drag in a note." }),
    ],
    content: loaded.content,
    editorProps: {
      attributes: { class: "nbWriting", "aria-label": "Notebook", role: "textbox", "aria-multiline": "true", spellcheck: "true" },
      handleDrop: (view, event, _slice, moved) => {
        const clip = moved ? null : readClip(event.dataTransfer);
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (!clip || !editorRef.current) return false;
        event.preventDefault();
        insertClip(editorRef.current, clip, paperList.current, at);
        return true;
      },
      handlePaste: (_view, event) => {
        const clip = readClip(event.clipboardData);
        if (!clip || !editorRef.current) return false;
        insertClip(editorRef.current, clip, paperList.current);
        return true;
      },
      handleDOMEvents: {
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
      if (!transaction.docChanged && !transaction.selectionSet) return;
      keepSoon();
      if (follow.current) clearTimeout(follow.current);
      follow.current = setTimeout(() => {
        if (editor.isDestroyed) return;
        const next = trailAt(editor);
        setTrail((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      }, 120);
      if (pause.current) clearTimeout(pause.current);
      pause.current = setTimeout(() => !editor.isDestroyed && setWriting(writingAt(editor)), PAUSE_MS);
    },
  });
  useEffect(() => {
    editorRef.current = editor;
    if (!editor || !left.selection || placed.current) return;
    // The caret goes back without taking the keyboard from the paper beside it.
    const { doc, tr } = editor.state;
    const within = (at: number) => doc.resolve(Math.max(0, Math.min(Number(at) || 0, doc.content.size)));
    editor.view.dispatch(tr.setSelection(TextSelection.between(within(left.selection.from), within(left.selection.to))).setMeta("addToHistory", false));
    placed.current = true;
  }, [editor, left]);
  useEffect(() => {
    if (!editor) return;
    const frame = requestAnimationFrame(() => {
      if (scrollTo.current && scroller.current && scrollToPlace(scroller.current, scrollTo.current)) scrollTo.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, part]);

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

  const change = (patch: { folder_id?: string | null; pin_question?: boolean }) =>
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
  useEffect(() => (editor ? receiveClips(insert) : undefined), [editor, insert]);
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
    if (beside) setSide("trail");
    // The writing has to be on screen to be scrolled to.
    requestAnimationFrame(() => {
      if (now.isDestroyed) return;
      // The caret goes after a citation: with the citation itself selected, typing would replace it.
      if (now.state.doc.nodeAt(at)?.isInline) now.commands.setTextSelection(at + 1);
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
        ? receiveUses(id, ({ paperId, use }) => {
            const at = placeOfUse(editor.state.doc, use, paperId);
            if (at === null) setError("That passage is no longer in this notebook.");
            else showAt(at, false);
          })
        : undefined,
    [editor, id, showAt],
  );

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
      onNotebook: (other) => (layout === "page" ? go(`/notebooks/${other}`) : setCurrentNotebook(other)),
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
    [id, saver, onOpen, layout, go, insert],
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
  const view = useMemo(() => ({ cites, works, onOpen, onTrail: (at: number) => showAt(at, true) }), [cites, works, onOpen, showAt]);
  const question = folderQuestion(folders ?? [], notebook.folder_id)?.text ?? "";
  const about = useMemo(() => ({ ...writing, question }), [writing, question]);

  function related(text: string) {
    setMenu(null);
    setAsked(text);
    setTab("relevant");
    setSide("notes");
    setPart("notes");
  }

  /** The writing to export, or the selected part of it, whose citations read as they do in the whole. */
  async function exported(pictures: boolean, selected = false): Promise<NotebookExport> {
    const whole = editor!.getJSON();
    const doc = selected ? { type: "doc", content: (editor!.state.selection.content().content.toJSON() as JSONContent[] | null) ?? [] } : whole;
    const drawn: NotebookExport["pictures"] extends ReadonlyMap<infer K, infer V> ? Map<K, V> : never = new Map();
    if (pictures) {
      for (const node of eachNode(doc)) {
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
    };
  }

  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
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
      await saveWord(await exported(true), title.trim() || "Notebook");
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
      await printDocument(what.title || "Notebook", toHtml(what, printedMath));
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
  async function checkDraft() {
    const what = await exported(false);
    await saver.flush();
    try {
      handDraft({ title: title.trim(), text: toMarkdown(what), folder_id: notebook.folder_id }, isAlone(window.location.search));
    } catch {
      report(new Error("This browser blocks storage, so the draft can’t be handed over. Copy it and paste it under Check a draft."));
      return;
    }
    go("/?view=drafts");
  }

  const exports: Array<MenuItem | "divider"> = [
    { label: "Word", hint: "A .docx, for Word or Google Docs", onSelect: () => void downloadWord() },
    { label: "LaTeX", hint: "A .zip with the text, references and figures, for Overleaf", onSelect: () => void downloadLatex() },
    { label: "Markdown", hint: "For Obsidian or Notion", onSelect: () => void downloadMarkdown() },
    { label: "PDF", hint: "Opens the print window: choose Save as PDF", onSelect: () => void printPdf() },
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
  const items: Array<MenuItem | "divider"> = [
    { label: "Record of how it was written", hint: "Sources, your notes and AI use, for an advisor", icon: <DocIcon />, onSelect: () => setRecording(editor!.getJSON()) },
    { label: "Check it against your papers", hint: "Fills in Check a draft, for you to start", icon: <Search />, onSelect: () => void checkDraft() },
    "divider",
    { label: "Move to a folder", icon: <FolderIcon />, onSelect: () => setMoving(true) },
    ...(notebook.folder_id
      ? [{ label: "Show the research question", checked: notebook.pin_question, onSelect: () => void change({ pin_question: !notebook.pin_question }) }]
      : []),
    {
      label: "Duplicate",
      icon: <Copy />,
      onSelect: () =>
        void saver
          .flush()
          .then(() => client.duplicateNotebook(id))
          .then((made) => {
            notebooks.set((all) => [made, ...(all ?? [])]);
            setCurrentNotebook(made.id);
            if (layout === "page") go(`/notebooks/${made.id}`);
          })
          .catch(report),
    },
    { label: "Delete notebook", icon: <Trash />, danger: true, onSelect: () => setEnding(true) },
  ];

  const parts = (
    <div className="nbParts" role="tablist" aria-label="Notebook">
      {(
        [
          ["write", "Write"],
          ...Object.entries(BESIDE),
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
        >
          {label}
        </button>
      ))}
    </div>
  );

  const showsQuestion = notebook.pin_question && notebook.folder_id && !(layout === "pane" && readingFolder === notebook.folder_id);
  const notesPanel = (
    <NotesPanel
      notebookId={id}
      used={used}
      pins={pins}
      tab={tab}
      onTab={setTab}
      writing={about}
      asked={asked}
      onAsked={setAsked}
      onInsert={(note, paper) => insert(noteClip(note, workOf(paper as Parameters<typeof workOf>[0])))}
      onOpen={onOpen}
      onError={report}
    />
  );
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
        if (layout === "page") router.push(`/notebooks/${use.notebook_id}`);
        else setCurrentNotebook(use.notebook_id);
      }}
    />
  );

  const showsAsk = (layout === "page" ? side : part) === "ask";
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
        intro="Ask about anything in your papers, notes, folders and notebooks. It finds what bears on your question, links every claim to its passage and asks what you may have missed. The writing stays yours: it doesn’t write or change your notebook."
        sees={selected ? `About “${selected.length > 40 ? `${selected.slice(0, 40).trimEnd()}…` : selected}”` : "Sees this notebook and where you are in it."}
        starters={words ? WRITING_STARTERS : question ? QUESTION_STARTERS : BLANK_STARTERS}
        onShowPaper={(paperId) => onOpen({ paperId, page: null, quote: null })}
        onAdded={() => void libraryPapers.refresh().catch(() => undefined)}
      />
    </div>
  );

  return (
    <NotebookProvider value={view}>
      <div className={`notebook ${layout} part-${part}`}>
        <header className="nbBar">
          {lead}
          <span className="nbStatus" role="status">
            {busy ?? said ?? SAID[status]}
          </span>
          {status === "failed" && (
            <button type="button" className="textButton" onClick={() => void saver.flush()}>
              Try now
            </button>
          )}
          <span className="nbWords">{words.toLocaleString("en-US")} words</span>
          <Menu
            label="Export this notebook"
            buttonClassName={layout === "page" ? "button small" : "iconButton"}
            title="Export"
            button={
              layout === "page" ? (
                <>
                  <Download /> Export <ChevronDown />
                </>
              ) : (
                <Download />
              )
            }
            align="end"
            disabled={!!busy}
            items={exports}
          />
          {tools}
          <Menu label="Notebook options" buttonClassName="iconButton" button={<More />} align="end" items={items} />
        </header>
        {layout === "pane" && parts}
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
        <div className="nbBody">
          <div className="nbMain">
            {editor && <Toolbar editor={editor} onMath={() => setMath({ latex: "", at: null, block: false })} onLink={() => setLinking(true)} onRelated={related} />}
            <div ref={scroller} className="nbScroll" onScroll={keepSoon} onMouseDown={(event) => event.target === event.currentTarget && editor && setTimeout(() => editor.commands.focus("end"), 0)}>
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
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    if (!editor) return;
                    editor.commands.setTextSelection(0);
                    editor.view.focus(); // at once: what is typed next belongs to the writing
                  }}
                />
                <EditorContent editor={editor} />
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
            <aside className="nbSide" aria-label="Notes, references and questions">
              <div className="nbParts" role="tablist" aria-label="Beside your writing">
                {(Object.keys(BESIDE) as Beside[]).map((value) => (
                  <button key={value} type="button" role="tab" aria-selected={side === value} onClick={() => setSide(value)}>
                    {BESIDE[value]}
                  </button>
                ))}
              </div>
              {side === "references" && referencesPanel}
              {side === "notes" && notesPanel}
              {side === "trail" && trailPanel}
              {askPanel}
            </aside>
          ) : (
            (part !== "write" || askOpened) && (
              <div className="nbSide" hidden={part === "write"}>
                {part === "notes" && notesPanel}
                {part === "references" && referencesPanel}
                {part === "trail" && trailPanel}
                {askPanel}
              </div>
            )
          )}
        </div>
      </div>
      {editor && <CiteMenu editor={editor} onAddSource={(query, at) => setSource({ query, at })} />}
      {menu && (
        <SelectionMenu
          {...menu}
          onRelated={() => related(menu.text)}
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
          folderId={notebook.folder_id}
          onClose={() => setMoving(false)}
          onMove={(folder_id) => {
            setMoving(false);
            void change({ folder_id });
          }}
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
      {ending && (
        <DeleteNotebookDialog
          notebook={{ ...notebook, title }}
          onClose={() => setEnding(false)}
          onDeleted={() => {
            forgetWriting(id);
            if (onDeleted) onDeleted();
            else if (onGone) onGone();
            else router.push("/?view=notebooks");
          }}
        />
      )}
    </NotebookProvider>
  );
}

const SAID: Record<SaveStatus, string> = {
  saved: "Saved",
  unsaved: "Saving…",
  saving: "Saving…",
  failed: "Not saved yet. Your writing is kept in this browser.",
  changed: "Not saved",
};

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

const BLOCKS = [
  { value: "0", label: "Text" },
  { value: "1", label: "Heading 1" },
  { value: "2", label: "Heading 2" },
  { value: "3", label: "Heading 3" },
];

function Toolbar({ editor, onMath, onLink, onRelated }: { editor: Editor; onMath: () => void; onLink: () => void; onRelated: (text: string) => void }) {
  const now = useEditorState({
    editor,
    selector: ({ editor }) => ({
      block: String([1, 2, 3].find((level) => editor.isActive("heading", { level })) ?? 0),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      bullets: editor.isActive("bulletList"),
      numbers: editor.isActive("orderedList"),
      quote: editor.isActive("blockquote"),
      link: editor.isActive("link"),
      table: editor.isActive("table"),
      selected: !editor.state.selection.empty && /\p{L}{2}/u.test(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, " ")),
    }),
  });
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const keys = mac ? "⌘" : "Ctrl+";
  const button = (label: string, icon: React.ReactNode, on: boolean | undefined, run: () => void, title = label) => (
    <button type="button" className={`iconButton small ${on ? "on" : ""}`} aria-label={label} aria-pressed={on} title={title} onMouseDown={(event) => event.preventDefault()} onClick={run}>
      {icon}
    </button>
  );
  const chain = () => editor.chain().focus();
  return (
    <div className="nbToolbar" role="toolbar" aria-label="Formatting">
      <select
        aria-label="Paragraph style"
        value={now.block}
        onChange={(event) => {
          const level = Number(event.target.value);
          if (level) chain().setHeading({ level: level as 1 | 2 | 3 }).run();
          else chain().setParagraph().run();
        }}
      >
        {BLOCKS.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <span className="barDivider" aria-hidden />
      {button("Bold", <b>B</b>, now.bold, () => chain().toggleBold().run(), `Bold (${keys}B)`)}
      {button("Italic", <i>I</i>, now.italic, () => chain().toggleItalic().run(), `Italic (${keys}I)`)}
      {button("Link", <LinkIcon />, now.link, onLink)}
      <span className="barDivider" aria-hidden />
      {button("Bulleted list", <ListIcon />, now.bullets, () => chain().toggleBulletList().run())}
      {button("Numbered list", <NumbersIcon />, now.numbers, () => chain().toggleOrderedList().run())}
      {button("Table", <TableIcon />, now.table, () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), "Insert a table")}
      <button type="button" className="barButton" onMouseDown={(event) => event.preventDefault()} onClick={onMath} title="Insert an equation. You can also type $x^2$.">
        <span className="nbSigma" aria-hidden>
          ∑
        </span>
        <span>Equation</span>
      </button>
      <span className="barDivider" aria-hidden />
      <button
        type="button"
        className="barButton"
        onMouseDown={(event) => event.preventDefault()}
        title="Cite a paper, figure or outside source. You can also type @."
        onClick={() => {
          const { from, $from } = editor.state.selection;
          const before = $from.parent.isTextblock ? editor.state.doc.textBetween($from.start(), from, "\n", "\ufffc").at(-1) : undefined;
          chain().insertContentAt(from, before && !/[\s(]/.test(before) ? " @" : "@").run();
        }}
      >
        <QuoteIcon />
        <span>Cite</span>
      </button>
      <button
        type="button"
        className="barButton"
        disabled={!now.selected}
        onMouseDown={(event) => event.preventDefault()}
        title={now.selected ? "Find your notes that go with the selected words" : "Select some words first"}
        onClick={() => {
          const { from, to } = editor.state.selection;
          onRelated(editor.state.doc.textBetween(from, to, " ", " ").trim());
        }}
      >
        <Search />
        <span>Find related thoughts</span>
      </button>
      {now.table && (
        <Menu
          label="Table"
          buttonClassName="barButton"
          button={<span>Change table</span>}
          items={[
            { label: "Add a row below", onSelect: () => chain().addRowAfter().run() },
            { label: "Add a column to the right", onSelect: () => chain().addColumnAfter().run() },
            { label: "Delete this row", onSelect: () => chain().deleteRow().run() },
            { label: "Delete this column", onSelect: () => chain().deleteColumn().run() },
            { label: "Delete the table", danger: true, onSelect: () => chain().deleteTable().run() },
          ]}
        />
      )}
    </div>
  );
}

/** On a right click on selected words. */
function SelectionMenu({
  x,
  y,
  onRelated,
  onCopy,
  onCopyAs,
  onClose,
}: {
  x: number;
  y: number;
  onRelated: () => void;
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
    <div className="menuList nbContextMenu" role="menu" ref={root} style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 270) }}>
      <button type="button" role="menuitem" className="menuItem" onClick={onRelated}>
        <Search /> <span className="menuText">Find related thoughts</span>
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

export function MoveDialog({ folderId, onMove, onClose }: { folderId: string | null; onMove: (folderId: string | null) => void; onClose: () => void }) {
  const folders = folderStore.use() ?? [];
  const [chosen, setChosen] = useState(folderId ?? "");
  const named = folders
    .map((folder) => ({ id: folder.id, name: folderPath(folders, folder.id).map((each) => each.name).join(" / ") }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Dialog title="Move to a folder" onClose={onClose}>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          onMove(chosen || null);
        }}
      >
        <label className="wide">
          <span>Folder</span>
          <select autoFocus value={chosen} onChange={(event) => setChosen(event.target.value)}>
            <option value="">No folder</option>
            {named.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <small>The notebook then shows the folder’s research question, and its papers come first when you cite.</small>
        </label>
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary">
            Move
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function DeleteNotebookDialog({ notebook, onDeleted, onClose }: { notebook: Pick<NotebookSummary, "id" | "title">; onDeleted: () => void; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title="Delete this notebook?" onClose={onClose}>
      <p>
        “{notebook.title.trim() || "Untitled notebook"}” and everything written in it will be deleted. This can’t be undone. Your papers, highlights and notes stay.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="detailsActions">
        <button type="button" className="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="button danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            client.deleteNotebook(notebook.id).then(
              () => {
                forgetPlace(notebook.id);
                notebooks.set((all) => (all ?? []).filter((each) => each.id !== notebook.id));
                onDeleted();
              },
              (caught: Error) => {
                setError(caught.message);
                setBusy(false);
              },
            );
          }}
        >
          Delete notebook
        </button>
      </div>
    </Dialog>
  );
}

