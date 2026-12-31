"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { folderPath } from "@/lib/folder-path";
import { keepPlace } from "@/lib/notebook-place";
import { folders as folderStore, notebooks, setCurrentNotebook, startNotebook } from "@/lib/notebook-store";
import { arriveAt, closeSide, closeTab, inOrderOfUse, inView, keepReady, keepTabs, moveTab, openBeside, openHere, openOn, readTabs, type OpenNotebooks } from "@/lib/notebook-tabs";
import { besideIn, notebookPassageHref, notebooksHref } from "@/lib/passage-link";
import { useWindowTitle } from "@/lib/use-window-title";
import { beWindow, BLOCKED, canOpenWindows, forgetWindow, hasWindow, isAlone, notebookWindow, openNotebookWindow, showPaper } from "@/lib/windows";

import { ChevronDown, ChevronLeft, Close, Columns, PopOut, SidebarLeft, Stack } from "./icons";
import { NotebookDivider, readSplit } from "./notebook-divider";
import { NotebookEditor } from "./notebook-editor";
import { NotebookExplorer } from "./notebook-explorer";
import type { Place } from "./notebook-nodes";
import { NotebookSwitcher } from "./notebook-switcher";
import { DropSides, NotebookTabs } from "./notebook-tabs";

const HOME = "/?view=notebooks";
const POP_OUT = "Open in its own window, to write beside a paper or on another screen";
const NONE: [] = [];

/** The notebook page, or a notebook in a window to itself. */
export function NotebookPage({ id }: { id: string }) {
  const address = useSearchParams();
  const [alone] = useState(() => isAlone(address.toString()));
  return alone ? <NotebookWindow id={id} /> : <NotebookWorkspace opened={id} />;
}

function useOpenPlace(from: { id: string; beside: string | null }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const { id, beside } = from;
  const openPlace = useCallback(
    (place: Place, notebook: string) => {
      const where = showPaper(place.paperId, place);
      setError(where === "blocked" ? BLOCKED : null);
      if (where === "here") router.push(notebookPassageHref(place, notebook, { id, beside }));
    },
    [router, id, beside],
  );
  const problem = error && (
    <p className="error nbError" role="alert">
      {error}{" "}
      <button type="button" className="textButton" onClick={() => setError(null)}>
        Dismiss
      </button>
    </p>
  );
  return { openPlace, setError, problem };
}

const titleIn = (all: Array<{ id: string; title: string }> | null, id: string) => {
  const notebook = all?.find((each) => each.id === id);
  return notebook && (notebook.title || "Untitled notebook");
};

function NotebookWindow({ id }: { id: string }) {
  const { openPlace, problem } = useOpenPlace({ id, beside: null });
  useWindowTitle(titleIn(notebooks.use(), id));
  useEffect(() => beWindow(notebookWindow(id), () => undefined), [id]);
  return (
    <main className="nbPage">
      {problem}
      <OneNotebook
        id={id}
        layout="page"
        openPlace={openPlace}
        from={id}
        beside={null}
        onDeleted={() => window.close()}
        lead={
          <Link href={HOME} className="iconButton" aria-label="Show your notebooks" title="Show your notebooks">
            <Stack />
          </Link>
        }
      />
    </main>
  );
}

const LIST_KEY = "intuitread.notebooks.list";
/** Without a choice made before, the list is there when there is room for it. */
function readListed(): boolean {
  try {
    const kept = window.localStorage.getItem(LIST_KEY);
    if (kept) return kept === "1" && window.innerWidth > 760;
  } catch {
    // storage is blocked
  }
  return typeof window !== "undefined" && window.innerWidth >= 1280;
}

/**
 * One notebook with the notes beside the writing, or two notebooks beside each other, with tabs for
 * all that are open, a list of all there are, and a switcher that works from the keyboard.
 */
function NotebookWorkspace({ opened }: { opened: string }) {
  const router = useRouter();
  const address = useSearchParams();
  // What is in view changes without the page being loaded again, so that each notebook keeps its
  // caret and what can be undone.
  const asked = /^\/notebooks\/([\w-]+)/.exec(usePathname())?.[1] ?? opened;
  const askedBeside = besideIn(address.toString(), asked);
  const all = notebooks.use();
  const folders = folderStore.use();
  const [open, setOpen] = useState(() => arriveAt(readTabs(), asked, askedBeside));
  // The address follows what is open a moment later. When it changes to something else, a link or
  // the way back led there.
  const [seen, setSeen] = useState({ asked, askedBeside });
  if (seen.asked !== asked || seen.askedBeside !== askedBeside) {
    setSeen({ asked, askedBeside });
    if (open.first !== asked || open.second !== askedBeside) setOpen(arriveAt(open, asked, askedBeside));
  }
  const { first, second, active } = open;
  const { openPlace, setError, problem } = useOpenPlace({ id: first, beside: second });
  const view = inView(open);
  const [ready, setReady] = useState(view);
  const nowReady = keepReady(ready, view, open.tabs);
  if (nowReady !== ready) setReady(nowReady);
  const [focused, setFocused] = useState(0);
  const [listed, setListed] = useState(readListed);
  const [switching, setSwitching] = useState<"here" | "beside" | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [split, setSplit] = useState(readSplit);
  const pair = useRef<HTMLDivElement>(null);

  useWindowTitle(view.flatMap((id) => titleIn(all, id) ?? []).join(" and ") || undefined);
  useEffect(() => {
    // Its own window was closed a moment ago, so this is where to come back to.
    for (const id of second ? [first, second] : [first]) if (!hasWindow(notebookWindow(id))) forgetWindow(notebookWindow(id));
  }, [first, second]);
  useEffect(() => keepTabs({ tabs: open.tabs, recent: open.recent }), [open.tabs, open.recent]);
  useEffect(() => setCurrentNotebook(active), [active]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "p") return;
      event.preventDefault(); // printing would give one screen of the app
      if (!document.querySelector("[role=dialog]")) setSwitching("here");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Goes from what is open to something else, and writes there next. */
  const go = (next: OpenNotebooks | null) => {
    if (!next) return router.push(HOME);
    // One that was last beside a paper would open at its notes.
    for (const id of inView(next)) if (!ready.includes(id)) keepPlace(id, { part: "write" });
    setOpen(next);
    window.history.replaceState(null, "", notebooksHref(next.first, next.second));
    setFocused((count) => count + 1);
  };
  const openOne = (id: string, beside: boolean) => {
    go(beside ? openBeside(open, id) : openHere(open, id));
    if (window.innerWidth <= 760) setListed(false); // it lies over the writing there
  };
  const start = (title: string, beside: boolean) =>
    void startNotebook(title, all?.find((each) => each.id === active)?.folder_id ?? null).then(
      (made) => openOne(made.id, beside),
      (caught: unknown) => setError((caught as Error).message),
    );
  const popOut = (id: string) => (openNotebookWindow(id) ? go(closeTab(open, id)) : setError(BLOCKED));
  const place = useCallback(
    (folderId: string | null) =>
      folderPath(folders ?? [], folderId)
        .map((folder) => folder.name)
        .join(" / "),
    [folders],
  );
  const offered = useMemo(() => inOrderOfUse(all ?? NONE, open), [all, open]);

  return (
    <main className="nbPage">
      <NotebookTabs
        // A notebook that was deleted, or is someone else's, has no tab.
        tabs={open.tabs.flatMap((id) => {
          const title = titleIn(all, id) ?? (view.includes(id) ? "Notebook" : null);
          return title ? [{ id, title }] : [];
        })}
        shown={view}
        active={active}
        lead={
          <>
            <Link href={HOME} className="iconButton" aria-label="Your notebooks" title="Your notebooks">
              <ChevronLeft />
            </Link>
            <button
              type="button"
              className={`iconButton ${listed ? "on" : ""}`}
              aria-label="List of notebooks"
              aria-expanded={listed}
              title={listed ? "Hide the list of notebooks" : "Show the list of notebooks"}
              onClick={() => {
                setListed(!listed);
                try {
                  window.localStorage.setItem(LIST_KEY, listed ? "0" : "1");
                } catch {
                  // storage is blocked: not remembered
                }
              }}
            >
              <SidebarLeft />
            </button>
          </>
        }
        dragged={dragged}
        onDrag={setDragged}
        onOpen={(id) => openOne(id, false)}
        onClose={(id) => {
          const next = closeTab(open, id);
          if (next && view.includes(id)) go(next);
          else if (next) setOpen(next);
          else {
            keepTabs({ tabs: [], recent: [] });
            go(null);
          }
        }}
        onMove={(id, to) => setOpen({ ...open, tabs: moveTab(open.tabs, id, to) })}
        onNew={() => start("", false)}
        onSwitch={() => setSwitching("here")}
      />
      {problem}
      <div className="nbWorkspace">
        {listed && <NotebookExplorer notebooks={all ?? NONE} place={place} shown={view} onOpen={openOne} onNew={() => start("", false)} />}
        <div ref={pair} className="nbOpen" style={{ "--split": split } as React.CSSProperties}>
          {nowReady.map((id) => {
            const shown = view.includes(id);
            const half = !!second && shown;
            const use = () => shown && id !== active && setOpen(openHere(open, id));
            return (
              <section
                key={id}
                hidden={!shown}
                className={half ? `nbPane nbHalf ${id === first ? "left" : ""} ${id === active ? "inUse" : ""}` : "nbWhole"}
                aria-label={titleIn(all, id) ?? "Notebook"}
                // Not on focus, which also comes back by itself when a dialog closes.
                onPointerDownCapture={use}
                onKeyDownCapture={use}
              >
                <OneNotebook
                  id={id}
                  layout={half ? "pane" : "page"}
                  // What another window sends goes to the one that was written in last.
                  away={id !== active}
                  focused={id === active ? focused : 0}
                  openPlace={openPlace}
                  from={first}
                  beside={second}
                  onGone={() => go(closeTab(open, id))}
                  goneLabel="Close it"
                  onNotebook={(other) => go(openHere(open, other, id))}
                  lead={
                    half && (
                      <button
                        type="button"
                        className="nbSwitch"
                        title="Show another notebook here"
                        onClick={() => {
                          setOpen(openHere(open, id));
                          setSwitching("here");
                        }}
                      >
                        <span>{titleIn(all, id) ?? "Notebook"}</span> <ChevronDown />
                      </button>
                    )
                  }
                  tools={
                    <>
                      {!half && (
                        <button type="button" className="iconButton nbBesideButton" aria-label="Open another notebook beside this one" title="Open another notebook beside this one" onClick={() => setSwitching("beside")}>
                          <Columns />
                        </button>
                      )}
                      {canOpenWindows() && (
                        <button type="button" className="iconButton" aria-label="Open in its own window" title={POP_OUT} onClick={() => popOut(id)}>
                          <PopOut />
                        </button>
                      )}
                    </>
                  }
                  end={
                    half && (
                      <button type="button" className="iconButton" aria-label="Show only the other notebook" title="Show only the other notebook. This one keeps its tab." onClick={() => go(closeSide(open, id))}>
                        <Close />
                      </button>
                    )
                  }
                />
              </section>
            );
          })}
          {second && <NotebookDivider pair={pair} split={split} onSplit={setSplit} />}
          {dragged && (
            <DropSides
              onDrop={(side) => {
                setDragged(null);
                go(openOn(open, dragged, side));
              }}
            />
          )}
        </div>
      </div>
      {switching && (
        <NotebookSwitcher
          notebooks={offered}
          place={place}
          beside={switching === "beside"}
          onOpen={openOne}
          onNew={start}
          onClose={() => setSwitching(null)}
        />
      )}
    </main>
  );
}

/** Links in it lead to a paper, and from there back to all that was in view. */
function OneNotebook({
  openPlace,
  from,
  beside,
  ...rest
}: Omit<React.ComponentProps<typeof NotebookEditor>, "onOpen" | "hrefOf"> & { openPlace: (place: Place, notebook: string) => void; from: string; beside: string | null }) {
  const { id } = rest;
  const onOpen = useCallback((place: Place) => openPlace(place, id), [openPlace, id]);
  const hrefOf = useCallback((place: Place) => notebookPassageHref(place, id, { id: from, beside }), [id, from, beside]);
  return <NotebookEditor {...rest} onOpen={onOpen} hrefOf={hrefOf} />;
}
