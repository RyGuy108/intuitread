"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { rememberNotebook, useNotebookBeside } from "@/lib/notebook-beside";
import { notebooks } from "@/lib/notebook-store";
import { keepTabs, openTabs, paperIn, paperTab, useOpenTabs, withoutTab, withUse } from "@/lib/notebook-tabs";
import { canOpenWindows } from "@/lib/windows";

import { Close, Expand, Plus, PopOut } from "./icons";
import { Dialog } from "./dialog";
import { NotebookChoice } from "./notebook-choice";
import { NotebookEditor } from "./notebook-editor";
import type { Place } from "./notebook-nodes";
import { TabList } from "./open-tabs";
import { ResizeHandle, type Dock } from "./side-panel";

export const MAX_NOTEBOOK = 900;

/** Notebooks beside the paper being read, in tabs. Hidden rather than closed, so the writer's place is kept. */
export function NotebookPane({
  paperId,
  folderId,
  hidden,
  dock,
  width,
  onWidth,
  onOpen,
  onClose,
  onPopOut,
  onError,
}: {
  paperId: string;
  /** The folder of the paper. */
  folderId: string | null;
  hidden: boolean;
  dock: Dock;
  width: number;
  onWidth: (width: number) => void;
  onOpen: (place: Place) => void;
  onClose: () => void;
  onPopOut: (notebookId: string) => void;
  onError: (caught: unknown) => void;
}) {
  const all = notebooks.use();
  const current = useNotebookBeside(paperId, folderId);
  const choose = (notebookId: string) => rememberNotebook(notebookId, { paperId, folderId });
  const open = useOpenTabs();
  const panel = useRef<HTMLElement>(null);
  const [choosing, setChoosing] = useState(false);
  const id = current?.id;
  const here = paperTab(paperId);
  // The notebook that is shown has a tab. The paper stays the one that was used last.
  useEffect(() => {
    if (id && !hidden) keepTabs(withUse(withUse(openTabs(), id), here));
  }, [id, here, hidden]);
  const tabs = open.tabs.flatMap((tab) => {
    const notebook = paperIn(tab) ? null : all?.find((each) => each.id === tab);
    return notebook ? [{ id: tab, title: notebook.title || "Untitled notebook" }] : [];
  });
  function closeTab(tab: string) {
    const at = tabs.findIndex((each) => each.id === tab);
    const next = tabs[at + 1] ?? tabs[at - 1];
    if (tab === id && !next) return onClose();
    const { tabs: rest, recent } = withoutTab(openTabs(), tab);
    keepTabs({ tabs: rest, recent });
    if (tab === id) choose(next.id);
  }
  const close = (
    <button type="button" className="iconButton small" onClick={onClose} aria-label="Close the notebook" title="Close the notebook (N)">
      <Close />
    </button>
  );
  return (
    <aside ref={panel} hidden={hidden} className={`sidePanel nbPane dock-${dock}`} style={{ "--panel-width": `${width}px` } as React.CSSProperties} aria-label="Notebook">
      <ResizeHandle panel={panel} dock={dock} width={width} onWidth={onWidth} max={MAX_NOTEBOOK} />
      {current ? (
        <>
          <header className="tabRow">
            <TabList label="Open notebooks" tabs={tabs} shown={[current.id]} active={current.id} onOpen={choose} onClose={closeTab} />
            <button type="button" className="iconButton small" aria-label="Open another notebook" title="Open another notebook" onClick={() => setChoosing(true)}>
              <Plus />
            </button>
            {choosing && (
              <Dialog title="Open another notebook" className="tabSwitcher" onClose={() => setChoosing(false)}>
                <NotebookChoice
                  folderId={folderId}
                  onChoose={(chosen) => {
                    setChoosing(false);
                    choose(chosen);
                  }}
                  onError={onError}
                />
              </Dialog>
            )}
            <span className="tabRowEnd">
              <Link className="iconButton small" href={`/notebooks/${current.id}`} aria-label="Open it on its own page" title="Open it on its own page">
                <Expand />
              </Link>
              {canOpenWindows() && (
                <button type="button" className="iconButton small" onClick={() => onPopOut(current.id)} aria-label="Open the notebook in its own window" title="Open the notebook in its own window, to write on another screen">
                  <PopOut />
                </button>
              )}
              {close}
            </span>
          </header>
          <NotebookEditor
            key={current.id}
            id={current.id}
            layout="pane"
            away={hidden}
            onOpen={onOpen}
            readingFolder={folderId}
            onNotebook={choose}
            onGone={() => void notebooks.refresh().catch(() => undefined)}
          />
        </>
      ) : (
        <>
          <header className="tabRow">
            <span className="tabRowEnd">{close}</span>
          </header>
          {all && (
            <div className="emptyPanel">
              <h2>Write while you read</h2>
              <p>Drag in a sentence, a figure or a note, and its link to the page stays with it.</p>
              <NotebookChoice folderId={folderId} onChoose={choose} onError={onError} />
            </div>
          )}
        </>
      )}
    </aside>
  );
}
