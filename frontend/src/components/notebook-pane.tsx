"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { notebooks, setCurrentNotebook, startNotebook, useCurrentNotebook } from "@/lib/notebook-store";
import { keepTabs, openTabs, paperIn, paperTab, useOpenTabs, withoutTab, withUse } from "@/lib/notebook-tabs";
import { canOpenWindows } from "@/lib/windows";

import { Close, Expand, Plus, PopOut } from "./icons";
import { Menu } from "./menu";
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
  const current = useCurrentNotebook(folderId);
  const open = useOpenTabs();
  const panel = useRef<HTMLElement>(null);
  const [starting, setStarting] = useState(false);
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
  const start = () => {
    setStarting(true);
    startNotebook("", folderId)
      .catch(onError)
      .finally(() => setStarting(false));
  };
  function closeTab(tab: string) {
    const at = tabs.findIndex((each) => each.id === tab);
    const next = tabs[at + 1] ?? tabs[at - 1];
    if (tab === id && !next) return onClose();
    const { tabs: rest, recent } = withoutTab(openTabs(), tab);
    keepTabs({ tabs: rest, recent });
    if (tab === id) setCurrentNotebook(next.id);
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
            <TabList label="Open notebooks" tabs={tabs} shown={[current.id]} active={current.id} onOpen={setCurrentNotebook} onClose={closeTab} />
            <Menu
              label="Open another notebook"
              title="Open another notebook"
              buttonClassName="iconButton small"
              button={<Plus />}
              items={[
                ...(all ?? []).filter((each) => !open.tabs.includes(each.id)).map((each) => ({ key: each.id, label: each.title || "Untitled notebook", onSelect: () => setCurrentNotebook(each.id) })),
                "divider",
                { label: "New notebook", icon: <Plus />, onSelect: start },
              ]}
            />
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
            onGone={() => {
              setCurrentNotebook(null);
              void notebooks.refresh().catch(() => undefined);
            }}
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
              <p>A notebook opens here beside the paper. Drag in a sentence, a figure or a note, and its link to the page stays with it.</p>
              <button type="button" className="button primary" onClick={start} disabled={starting}>
                Start a notebook
              </button>
            </div>
          )}
        </>
      )}
    </aside>
  );
}
