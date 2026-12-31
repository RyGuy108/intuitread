"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { notebooks, setCurrentNotebook, startNotebook, useCurrentNotebook } from "@/lib/notebook-store";

import { canOpenWindows } from "@/lib/windows";

import { ChevronDown, Close, Expand, Plus, PopOut } from "./icons";
import { Menu } from "./menu";
import { NotebookEditor } from "./notebook-editor";
import type { Place } from "./notebook-nodes";
import { ResizeHandle, type Dock } from "./side-panel";

export const MAX_NOTEBOOK = 900;

/** A notebook beside the paper being read. Hidden rather than closed, so the writer's place is kept. */
export function NotebookPane({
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
  const panel = useRef<HTMLElement>(null);
  const [starting, setStarting] = useState(false);
  const start = () => {
    setStarting(true);
    startNotebook("", folderId)
      .catch(onError)
      .finally(() => setStarting(false));
  };
  const close = (
    <button type="button" className="iconButton small" onClick={onClose} aria-label="Close the notebook" title="Close the notebook (N)">
      <Close />
    </button>
  );
  return (
    <aside ref={panel} hidden={hidden} className={`sidePanel nbPane dock-${dock}`} style={{ "--panel-width": `${width}px` } as React.CSSProperties} aria-label="Notebook">
      <ResizeHandle panel={panel} dock={dock} width={width} onWidth={onWidth} max={MAX_NOTEBOOK} />
      {current ? (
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
          lead={
            <>
              {close}
              <Menu
                label="Choose a notebook"
                align="start"
                buttonClassName="nbSwitch"
                button={
                  <>
                    <span>{current.title || "Untitled notebook"}</span> <ChevronDown />
                  </>
                }
                items={[
                  ...(all ?? []).slice(0, 12).map((each) => ({
                    label: each.title || "Untitled notebook",
                    checked: each.id === current.id,
                    onSelect: () => setCurrentNotebook(each.id),
                  })),
                  "divider",
                  { label: "New notebook", icon: <Plus />, onSelect: start },
                ]}
              />
              <Link className="iconButton small" href={`/notebooks/${current.id}`} aria-label="Open it on its own page" title="Open it on its own page">
                <Expand />
              </Link>
              {canOpenWindows() && (
                <button type="button" className="iconButton small" onClick={() => onPopOut(current.id)} aria-label="Open the notebook in its own window" title="Open the notebook in its own window, to write on another screen">
                  <PopOut />
                </button>
              )}
            </>
          }
        />
      ) : (
        <>
          <header className="nbBar">{close}</header>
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
