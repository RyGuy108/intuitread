"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Folder, NotebookSummary, Paper } from "@/lib/api";
import { pauseDrawing } from "@/lib/draw-order";
import { researchOf } from "@/lib/folder-path";
import { laterComponent } from "@/lib/later";
import { libraryAddress } from "@/lib/library-view";
import { rememberNotebook } from "@/lib/notebook-beside";
import { keepPlace } from "@/lib/notebook-place";
import { folders as folderStore, libraryPapers, notebooks, startNotebook } from "@/lib/notebook-store";
import { takeBack } from "@/lib/notebook-trash";
import { arriveAt, CHOOSE, closeSide, closeTab, goToTab, inView, keepReady, keepTabs, moveTab, NOTHING, openBeside, openHere, openOn, openTabs, paperIn, paperTab, separate, showAlone, tabsOf, withoutTab, type OnScreen, type Side } from "@/lib/notebook-tabs";
import { readPassageTarget, screenHref, screenIn, type PassageTarget } from "@/lib/passage-link";
import { NotedIn } from "@/lib/paper-titles";
import { useWindowTitle } from "@/lib/use-window-title";
import { returnToTabs } from "@/lib/workspace";
import { beWindow, BLOCKED, canOpenWindows, forgetWindow, hasWindow, isAlone, linkTarget, notebookWindow, openNotebookWindow, paperWindow, showPaper } from "@/lib/windows";

import { FolderTrail } from "./folder-trail";
import { ChevronLeft, Close, Columns, ListIcon, PopOut, Stack } from "./icons";
import { NotebookChoice } from "./notebook-choice";
import type { BarAction, EditorProps } from "./notebook-editor";
import { NotebookExplorer } from "./notebook-explorer";
import type { Place } from "./notebook-nodes";
import { DropSides, LibraryTab, OpenTabsRow, type Arrangement, type Switching } from "./open-tabs";
import type { ReaderProps } from "./reader";
import { SplitDivider, useSplit } from "./split-divider";

// Neither waits for the code of the other. The one in the address is asked for right away.
const Reader = laterComponent<ReaderProps>(
  () => import("./reader").then((code) => code.Reader),
  (_, failed) => <p className="status loadingPage">{failed ? "The reader couldn’t be loaded. Reload the page to try again." : "Opening paper…"}</p>,
);
const NotebookEditor = laterComponent<EditorProps>(
  () => import("./notebook-editor").then((code) => code.NotebookEditor),
  (_, failed) => (
    <p className="hint nbProblem" role="status">
      {failed ? "The notebook couldn’t be loaded. Reload the page to try again." : "Opening your notebook…"}
    </p>
  ),
);
if (typeof window !== "undefined") void (window.location.pathname.startsWith("/papers/") ? Reader : NotebookEditor).load();

const START: Omit<Place, "paperId"> = { page: null, quote: null };
const NO_PLACE = { ...START, summary: false };
const NONE: [] = [];
const LIST_KEY = "intuitread.notebooks.list";
/** On a phone one side is shown at a time, as in the stylesheet. */
const isSmall = () => window.innerWidth <= 760;

/** Whether the list of notebooks was open. On a phone it would lie over the writing. */
function readListed(): boolean {
  try {
    return window.localStorage.getItem(LIST_KEY) === "1" && !isSmall();
  } catch {
    return false; // storage is blocked
  }
}

/** Where each paper in view starts: at the place that the address names in the first of them. */
function arrivalsAt({ first, second }: { first: string; second: string | null }, search: string): Record<string, PassageTarget> {
  const target = readPassageTarget(search);
  const [one, two] = [first, second].filter((id) => id && paperIn(id));
  return { ...(one && { [one]: target }), ...(two && { [two]: { ...target, ...NO_PLACE } }) };
}

/** Papers and notebooks: one, or two beside each other, under one row of tabs for all that are open. */
export function Screen() {
  const pathname = usePathname();
  const address = useSearchParams();
  const at = screenIn(pathname, address);
  if (at) return <Sides at={at} asked={`${pathname}?${address}`} address={address} />;
  return (
    <div className="readerError">
      <p className="error" role="alert">
        There is no paper or notebook at this address.
      </p>
      <Link href="/">Back to the library</Link>
    </div>
  );
}

function useResearch(books: NotebookSummary[] | null, papers: Paper[] | null, folders: Folder[] | null): Map<string, string | null> | null {
  return useMemo(() => {
    if (!books || !papers || !folders) return null;
    const placed = [...books.map((each) => [each.id, each.folder_id] as const), ...papers.map((each) => [paperTab(each.id), each.folder_id] as const)];
    return new Map(placed.map(([id, folderId]) => [id, researchOf(folders, folderId)]));
  }, [books, papers, folders]);
}

function Sides({ at, asked, address }: { at: { first: string; second: string | null }; asked: string; address: URLSearchParams }) {
  const router = useRouter();
  // The window is for this one alone. It has no tabs, and another opens in a window of its own.
  const [alone] = useState(() => isAlone(address.toString()));
  const [open, setOpen] = useState(() => arriveAt(alone ? NOTHING : openTabs(), at.first, at.second));
  const [arrivals, setArrivals] = useState(() => arrivalsAt(at, address.toString()));
  // What is in view changes without the page being loaded again, so that each notebook keeps its
  // caret and what can be undone. The address follows a moment later: when it changes to something
  // else, a link or the way back led there.
  const [seen, setSeen] = useState(asked);
  if (seen !== asked) {
    setSeen(asked);
    if (screenHref(at.first, at.second) !== screenHref(open.first, open.second)) {
      setOpen(arriveAt(open, at.first, at.second));
      setArrivals(arrivalsAt(at, address.toString()));
    }
  }
  const { first, second, active } = open;
  const view = inView(open);
  const paper = view.find((id) => paperIn(id));
  /** The paper that is read, which the keys are for: the one in use, or the one beside the notebook that is. */
  const read = paperIn(active) ? active : paper;
  const papersOnly = view.length > 1 && view.every(paperIn);
  /** The notebook that is written in: the one in use, or the one beside the paper that is. */
  const written = active !== CHOOSE && !paperIn(active) ? active : view.find((id) => id !== CHOOSE && !paperIn(id));
  const [ready, setReady] = useState(view);
  const nowReady = keepReady(ready, view, open.tabs);
  if (nowReady !== ready) setReady(nowReady);

  const allNotebooks = notebooks.use();
  const papers = libraryPapers.use();
  const folders = folderStore.use();
  /** What the reader has read of the paper itself, which can be sooner than the list, and newer. */
  const [named, setNamed] = useState<{ id: string; title: string } | null>(null);
  const titleOf = (id: string): string | undefined => {
    if (named?.id === id) return named.title;
    if (paperIn(id)) return papers?.find((each) => each.id === paperIn(id))?.title;
    const notebook = allNotebooks?.find((each) => each.id === id);
    return notebook && (notebook.title || "Untitled notebook");
  };
  const folderOf = (id: string | undefined) => (id ? ((paperIn(id) ? papers?.find((each) => each.id === paperIn(id)) : allNotebooks?.find((each) => each.id === id))?.folder_id ?? null) : null);
  const folderId = folderOf(active === CHOOSE ? paper : active);

  /** Which research each notebook and paper is of, once that is known. */
  const research = useResearch(allNotebooks, papers, folders);
  // Each research has tabs of its own. Of two beside each other, the left one says which are shown.
  const here = research?.get((first === CHOOSE ? second : first) ?? "") ?? null;
  const near = (id: string) => !research || view.includes(id) || research.get(id) === here;
  const row = tabsOf(open, near);

  const [error, setError] = useState<string | null>(null);
  const report = useCallback((caught: unknown) => setError((caught as Error).message), []);
  const [focus, setFocus] = useState({ id: "", count: 0 });
  const [listed, setListed] = useState(readListed);
  const [switching, setSwitching] = useState<Switching>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [split, setSplit] = useSplit(papersOnly ? "papers" : paper ? "paper" : "notebooks", !!paper && paper === second);

  useWindowTitle(view.flatMap((id) => titleOf(id) ?? []).join(" and ") || undefined);
  const aloneWith = alone && !paper ? first : null;
  useEffect(() => (aloneWith ? beWindow(notebookWindow(aloneWith), () => undefined) : undefined), [aloneWith]);
  useEffect(() => {
    if (alone) return;
    // Its own window was closed a moment ago, so this is where to come back to.
    for (const id of second ? [first, second] : [first]) if (!paperIn(id) && !hasWindow(notebookWindow(id))) forgetWindow(notebookWindow(id));
  }, [alone, first, second]);
  useEffect(() => (alone ? undefined : keepTabs({ tabs: open.tabs, recent: open.recent, pairs: open.pairs })), [alone, open.tabs, open.recent, open.pairs]);
  const inUse = allNotebooks?.find((each) => each.id === active);
  const ownFolder = inUse?.folder_id;
  useEffect(() => {
    if (inUse) rememberNotebook(active, { folderId: ownFolder });
  }, [active, inUse, ownFolder]);

  /** Goes from what is open to something else, at a place in the paper if one is given. */
  function go(next: OnScreen, { place, instead = false }: { place?: Place; instead?: boolean } = {}) {
    const after = inView(next);
    const added = after.filter((id) => !view.includes(id));
    const papersAdded = added.filter(paperIn);
    for (const id of added) if (!after.some(paperIn) && !ready.includes(id)) keepPlace(id, { part: "write" }); // beside a paper it was at its notes
    setOpen(next);
    const { pathname, search } = window.location;
    const cited = place && paperTab(place.paperId);
    const href = screenHref(next.first, next.second, search, after.find(paperIn) === cited ? place : undefined);
    if (papersAdded.length && !place) returnToTabs(href);
    // The browser's way back leads to what was there before, but not to what was closed.
    const further = !instead && added.some((id) => paperIn(id) || (id !== CHOOSE && view.some((each) => !after.includes(each) && each !== CHOOSE)));
    if (href !== pathname + search) window.history[further ? "pushState" : "replaceState"](null, "", href);
    if (place || papersAdded.length) {
      const start = { ...readPassageTarget(search), ...NO_PLACE };
      setArrivals({ ...arrivals, ...Object.fromEntries(papersAdded.map((id) => [id, start])), ...(cited && { [cited]: { ...start, page: place.page, quote: place.quote } }) });
    }
    // The keyboard goes along, but not when a side is only clicked in: it is where the click was then.
    if (!place && !paperIn(next.active)) setFocus(({ count }) => ({ id: next.active, count: count + 1 }));
  }
  /** Whether it is shown in another window, which is where it belongs then. */
  function elsewhere(id: string, place = START): boolean {
    const wanted = paperIn(id);
    if (!wanted) return hasWindow(notebookWindow(id)) && openNotebookWindow(id);
    const where = showPaper(wanted, place);
    setError(where === "blocked" ? BLOCKED : null);
    return where !== "here";
  }
  const openOne = (id: string, beside: boolean) => {
    if (!view.includes(id) && elsewhere(id)) return;
    go(beside ? openBeside(open, id) : goToTab(open, id));
    if (isSmall()) setListed(false); // it lies over the writing there
  };
  /** From a notebook to the sentence it cites. The notebook stays, and stays in use. */
  const openPlace = (place: Place, from: string) => {
    const cited = paperTab(place.paperId);
    if (!elsewhere(cited, place)) go(openBeside(open, cited, from, !isSmall()), { place });
    // In the paper's own window it has been shown already, but may be out of view.
    else if (alone && isSmall() && view.includes(cited)) setOpen(openHere(open, cited));
  };
  const start = (title: string, beside: boolean) => void startNotebook(title, folderId).then((made) => openOne(made.id, beside), report);
  const { back, backLabel } = useMemo(() => readPassageTarget(address.toString()), [address]);
  // To where it was opened from.
  // Or else to the library as it was left, or to its workspace.
  const known = address.has("back");
  const home = useMemo(() => (known ? back : libraryAddress(here)), [known, back, here]);
  const homeLabel = alone ? "Show the library" : known ? backLabel : "Back to library";
  const close = (id: string) => {
    // What is open in a window of its own isn't shown here too: the two would keep their places over each other.
    const next = closeTab(open, id, (each) => near(each) && !hasWindow(paperIn(each) ? paperWindow(paperIn(each)!) : notebookWindow(each)));
    if (next) return view.includes(id) ? go(next, { instead: true }) : setOpen(next);
    keepTabs(withoutTab(open, id));
    if (alone) window.close();
    else router.push(home);
  };
  /** From a tab that is dragged onto a side, or from its menu. */
  const arrange = (id: string, how: Arrangement) => {
    if (how === "apart") return view.includes(id) ? go(separate(open, id), { instead: true }) : setOpen(separate(open, id));
    if (view.includes(id) || !elsewhere(id)) go(how === "alone" ? showAlone(open, id) : openOn(open, id, how));
  };
  const landsOn = (side: Side): string => {
    const there = second && (side === "left" ? first : second);
    if (!there || there === dragged || view.includes(CHOOSE)) return `Show on the ${side}`;
    return second && dragged && view.includes(dragged) ? "Swap sides" : `Show here instead of “${titleOf(there) ?? "this"}”`;
  };
  const popOut = (id: string) => (openNotebookWindow(id) ? close(id) : setError(BLOCKED));

  /** A link in one side changes that side, or the other when it leads to the other kind. */
  function follow(event: React.MouseEvent, from: string) {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || link.target || link.hasAttribute("download")) return;
    const to = linkTarget(link.href, window.location.origin);
    if (!to?.paperId && !to?.notebookId) return;
    event.preventDefault();
    if (to.paperId && !paperIn(from)) return openPlace({ paperId: to.paperId, ...to.place }, from);
    const id = to.paperId ? paperTab(to.paperId) : to.notebookId!;
    const place = to.paperId && to.place.page ? { paperId: to.paperId, ...to.place } : undefined;
    go(!paperIn(from) === !paperIn(id) ? openHere(open, id, from) : openBeside(open, id, from), { place });
  }

  // The reader is not drawn again for what changes only here, so it is given the same functions each time.
  const actions: PaperActions = {
    showNotebook: (id, from, stays) => go(openBeside(open, id ?? CHOOSE, from, stays && !isSmall())),
    closeBeside: (id) => go(closeSide(open, id === first ? second! : first), { instead: true }),
    close,
    openBeside: () => setSwitching("beside"),
    name: (id, title) => setNamed({ id, title }),
  };
  const openLatest = useRef((id: string) => openOne(id, !!paper));
  useEffect(() => {
    openLatest.current = (id) => openOne(id, !!paper);
  });
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  // A notebook that was deleted here comes back to where it was: beside the paper, or in a tab.
  useEffect(() => takeBack((id) => openLatest.current(id)), []);
  const [steady] = useState<PaperActions>(() => ({
    showNotebook: (...given) => latest.current.showNotebook(...given),
    closeBeside: (id) => latest.current.closeBeside(id),
    close: (id) => latest.current.close(id),
    openBeside: () => latest.current.openBeside(),
    name: (id, title) => latest.current.name(id, title),
  }));
  const [arrived] = useState(open);
  useEffect(() => {
    const beside = arrived.second;
    if (!beside || paperIn(beside) || !paperIn(arrived.first)) return;
    // Deleted since this address was kept: the paper opens without it.
    void notebooks.refresh().then(() => {
      if (!notebooks.now()?.some((each) => each.id === beside)) latest.current.close(beside);
    }, () => undefined);
  }, [arrived]);

  const lead = useMemo(() => {
    return (
      <Link href={home} className="iconButton sideLead" aria-label={homeLabel} title={homeLabel} onNavigate={pauseDrawing}>
        {alone ? <Stack /> : <ChevronLeft />}
      </Link>
    );
  }, [alone, home, homeLabel]);
  const closeOne = (id: string) => <CloseSide onClick={() => go(closeSide(open, id), { instead: true })} />;
  const besideThis: BarAction = { short: "Beside", plain: true, label: "Open something beside this", hint: "Another notebook, or a paper", icon: <Columns />, onSelect: () => setSwitching("beside") };

  const list = (show: boolean) => {
    setListed(show);
    try {
      window.localStorage.setItem(LIST_KEY, show ? "1" : "0");
    } catch {
      // storage is blocked: not remembered
    }
  };
  const allBeside: BarAction = { short: "Notebooks", label: "Show the list of notebooks", icon: <ListIcon />, checked: listed, onSelect: () => list(!listed) };

  return (
    <div className={`screen ${alone ? "alone" : ""} ${row.tabs.length < 2 ? "single" : ""}`}>
      {!alone && (
        <OpenTabsRow
          open={row}
          shown={view}
          active={active}
          folderId={folderId}
          named={named}
          lead={<LibraryTab href={home} title={homeLabel} />}
          dragged={dragged}
          onDrag={setDragged}
          onOpen={openOne}
          onNew={start}
          onClose={close}
          onMove={(id, to) => setOpen({ ...open, tabs: moveTab(open, id, to) })}
          onArrange={arrange}
          switching={switching}
          onSwitching={setSwitching}
        />
      )}
      {error && (
        <p className="error nbError" role="alert">
          {error}{" "}
          <button type="button" className="textButton" onClick={() => setError(null)}>
            Dismiss
          </button>
        </p>
      )}
      <div className="screenBody">
        {listed && !paper && !alone && <NotebookExplorer notebooks={allNotebooks ?? NONE} folders={folders ?? NONE} folderId={folderId} shown={view} onOpen={openOne} onNew={() => start("", false)} onHide={() => list(false)} />}
        <div className="sides" style={{ "--split": split } as React.CSSProperties}>
          {nowReady.map((id) => {
            const shown = view.includes(id);
            const half = !!second && shown;
            const use = () => shown && id !== active && setOpen(openHere(open, id));
            return (
              <section
                key={id}
                hidden={!shown}
                className={`side ${half ? "half" : ""} ${half && id === first ? "left" : ""} ${half && id === active ? "inUse" : ""}`}
                aria-label={titleOf(id) ?? (paperIn(id) ? "Paper" : "Notebook")}
                // Not on focus, which also comes back by itself when a dialog closes.
                onPointerDownCapture={use}
                onKeyDownCapture={use}
                onClickCapture={(event) => follow(event, id)}
              >
                {paperIn(id) ? (
                  <NotedIn.Provider value={folderOf(id)}>
                    <PaperSide
                      id={id}
                      arrival={arrivals[id]}
                      inUse={id === read}
                      alone={alone}
                      beside={second && (id === first ? second : first)}
                      share={half ? (id === first ? split : 1 - split) : 1}
                      lead={lead}
                      closable={half && !alone}
                      actions={steady}
                    />
                  </NotedIn.Provider>
                ) : id === CHOOSE ? (
                  <div className="notebook pane">
                    <header className="nbBar">
                      <span className="sideTitle">Notebook</span>
                      {closeOne(id)}
                    </header>
                    {allNotebooks && papers && (
                      <div className="emptyPanel">
                        <h2>Write while you read</h2>
                        <p>Drag in a sentence, a figure or a note, and its link to the page stays with it.</p>
                        <NotebookChoice folderId={folderOf(paper)} onChoose={(chosen) => openOne(chosen, true)} onError={report} />
                      </div>
                    )}
                  </div>
                ) : (
                  <NotebookSide
                    id={id}
                    layout={half ? "pane" : "page"}
                    // What is sent from the paper, or from another window, goes to the one that is written in.
                    away={id !== written}
                    focused={id === focus.id ? focus.count : 0}
                    onPlace={openPlace}
                    readingFolder={paper && folderOf(paper)}
                    onDeleted={alone && !paper ? () => window.close() : undefined}
                    onGone={() => close(id)}
                    goneLabel="Close it"
                    onNotebook={alone && !paper ? undefined : (other) => go(openHere(open, other, id))}
                    lead={
                      !half && (
                        <>
                          {lead}
                          {allNotebooks && <FolderTrail folderId={folderOf(id)} />}
                        </>
                      )
                    }
                    actions={
                      alone && !paper
                        ? NONE
                        : [
                            ...(alone ? [] : [besideThis]),
                            ...(canOpenWindows() ? [{ short: "Window", plain: true, label: "Open in its own window", hint: "To write on another screen", icon: <PopOut />, onSelect: () => popOut(id) }] : []),
                            ...(alone || paper ? [] : [allBeside]),
                          ]
                    }
                    end={half && closeOne(id)}
                  />
                )}
              </section>
            );
          })}
          {second && <SplitDivider split={split} onSplit={setSplit} />}
          {dragged && (
            <DropSides
              says={landsOn}
              onDrop={(side) => {
                setDragged(null);
                arrange(dragged, side);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

const CloseSide = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="iconButton closeSide" aria-label="Close this side" title="Show only the other side. This one keeps its tab." onClick={onClick}>
    <Close />
  </button>
);

interface PaperActions {
  /** Shows a notebook beside the paper `from`, or the choice of one. The paper can stay the one in use. */
  showNotebook: (id: string | null, from: string, stays: boolean) => void;
  /** Takes out of view what is beside it. */
  closeBeside: (id: string) => void;
  close: (id: string) => void;
  openBeside: () => void;
  name: (id: string, title: string) => void;
}

function PaperSide({
  id,
  share,
  closable,
  actions,
  ...rest
}: Pick<ReaderProps, "arrival" | "inUse" | "alone" | "beside" | "share" | "lead"> & { id: string; closable: boolean; actions: PaperActions }) {
  // Only how it starts: from then on the paper measures what it has.
  const [startsWith] = useState(share);
  const other = rest.beside;
  const end = useMemo(() => closable && other && <CloseSide onClick={() => actions.closeBeside(other)} />, [closable, other, actions]);
  const given = useMemo(
    () => ({
      onBeside: actions.openBeside,
      onNotebook: (notebook: string | null, stays: boolean) => actions.showNotebook(notebook, id, stays),
      onCloseNotebook: () => actions.closeBeside(id),
      onLeave: () => actions.close(id),
      onTitle: (title: string) => actions.name(id, title),
    }),
    [id, actions],
  );
  return <Reader paperId={paperIn(id)!} share={startsWith} end={end} {...given} {...rest} />;
}

function NotebookSide({ onPlace, ...rest }: Omit<EditorProps, "onOpen"> & { onPlace: (place: Place, from: string) => void }) {
  const { id } = rest;
  const latest = useRef(onPlace);
  useEffect(() => {
    latest.current = onPlace;
  });
  const onOpen = useCallback((place: Place) => latest.current(place, id), [id]);
  return <NotebookEditor {...rest} onOpen={onOpen} />;
}
