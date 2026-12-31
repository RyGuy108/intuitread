"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { folderPath } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import { folders as folderStore, libraryPapers, notebooks } from "@/lib/notebook-store";
import { inOrderOfUse, paperIn, paperTab, type OpenTabs, type Side } from "@/lib/notebook-tabs";
import type { Entry } from "@/lib/open-list";

import { Close, DocIcon, NotebookIcon, Plus } from "./icons";
import { MathText } from "./math-text";
import { commandKey, TabSwitcher } from "./tab-switcher";

/** Every notebook and paper that can have a tab, by the name of the tab. */
function useEntries(): Entry[] {
  const allNotebooks = notebooks.use();
  const papers = libraryPapers.use();
  return useMemo(
    () => [
      ...(allNotebooks ?? []).map((each) => ({ id: each.id, title: each.title || "Untitled notebook", by: "", folderId: each.folder_id })),
      ...(papers ?? []).map((paper) => ({
        id: paperTab(paper.id),
        title: paper.title,
        by: paper.authors.length || paper.year ? authorsAndYear(paper.authors, paper.year) : "",
        folderId: paper.folder_id,
      })),
    ],
    [allNotebooks, papers],
  );
}

export interface TabListProps {
  /** `place` is its folder, for two that go by the same name. */
  tabs: Array<{ id: string; title: string; place?: string }>;
  /** Those in view. */
  shown: string[];
  active: string;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onMove?: (id: string, to: string) => void;
  dragged?: string | null;
  onDrag?: (id: string | null) => void;
  label: string;
}

/** Tabs with a cross each. With `onDrag` one can be dragged to another place in the row, or out of it. */
export function TabList({ tabs, shown, active, onOpen, onClose, onMove, dragged = null, onDrag, label }: TabListProps) {
  const row = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    row.current?.querySelector(".inUse")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);
  const done = () => {
    onDrag?.(null);
    setOver(null);
  };
  return (
    <div ref={row} className="tabStrip" role="group" aria-label={label}>
      {tabs.map(({ id, title, place }) => (
        <div
          key={id}
          className={`openTab ${shown.includes(id) ? "shown" : ""} ${id === active ? "inUse" : ""} ${dragged && over === id && dragged !== id ? "target" : ""}`}
          draggable={!!onDrag}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            // Its name isn’t text to put in the writing.
            event.dataTransfer.setData("application/x-intuitread-tab", id);
            // Chrome gives up the drag when the page changes while it starts.
            setTimeout(() => onDrag?.(id), 0);
          }}
          onDragEnd={done}
          onDragOver={(event) => {
            if (!dragged) return;
            event.preventDefault();
            setOver(id);
          }}
          onDragLeave={() => setOver((now) => (now === id ? null : now))}
          onDrop={(event) => {
            if (!dragged) return;
            event.preventDefault();
            onMove?.(dragged, id);
            done();
          }}
          // The middle button closes a tab, as in a browser.
          onAuxClick={(event) => event.button === 1 && onClose(id)}
          onMouseDown={(event) => event.button === 1 && event.preventDefault()}
        >
          <button type="button" aria-current={id === active ? "page" : undefined} title={place ? `${title} (in ${place})` : title} onClick={() => onOpen(id)}>
            {paperIn(id) ? <DocIcon /> : <NotebookIcon />}
            <span>
              <MathText text={title} />
            </span>
            {place && <span className="tabPlace">{place}</span>}
          </button>
          <button type="button" className="iconButton small" aria-label={`Close ${title}`} title="Close" onClick={() => onClose(id)}>
            <Close />
          </button>
        </div>
      ))}
    </div>
  );
}

export type Switching = "here" | "beside" | null;

/** The row over a notebook or a paper: all that is open, and a way to open more. */
export function OpenTabsRow({
  open,
  shown,
  active,
  folderId,
  title,
  lead,
  onOpen,
  onNew,
  onClose,
  onMove,
  dragged,
  onDrag,
  switching,
  onSwitching,
}: {
  open: OpenTabs;
  shown: string[];
  active: string;
  /** The folder that the active one is in. */
  folderId: string | null;
  /** What the active one is called while the lists are loading. */
  title?: string;
  lead?: React.ReactNode;
  onOpen: (id: string, beside: boolean) => void;
  onNew: (title: string, beside: boolean) => void;
  onClose: (id: string) => void;
  onMove: (id: string, to: string) => void;
  dragged: string | null;
  onDrag: (id: string | null) => void;
  switching: Switching;
  onSwitching: (switching: Switching) => void;
}) {
  const entries = useEntries();
  const folders = folderStore.use();
  const loading = [notebooks.use(), libraryPapers.use(), folders].includes(null);
  const known = useMemo(() => new Map(entries.map((each) => [each.id, each])), [entries]);
  const offered = useMemo(() => inOrderOfUse(entries, open), [entries, open]);
  const ask = useRef(onSwitching);
  useEffect(() => {
    ask.current = onSwitching;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "p") return;
      event.preventDefault(); // printing would give one screen of the app
      if (!document.querySelector("[role=dialog]")) ask.current("here");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // What was deleted, or is someone else's, has no tab.
  const named = open.tabs.flatMap((id) => {
    const name = known.get(id)?.title ?? (id === active ? title : undefined) ?? (shown.includes(id) ? (paperIn(id) ? "Paper" : "Notebook") : null);
    return name ? [{ id, title: name }] : [];
  });
  const tabs = named.map((tab) => {
    const alike = named.some((other) => other.id !== tab.id && other.title === tab.title);
    return alike ? { ...tab, place: folderPath(folders ?? [], known.get(tab.id)?.folderId ?? null).at(-1)?.name ?? "no folder" } : tab;
  });
  return (
    <>
      <div className="tabRow">
        {lead}
        <TabList
          label="Open notebooks and papers"
          tabs={tabs}
          shown={shown}
          active={active}
          onOpen={(id) => onOpen(id, false)}
          onClose={onClose}
          onMove={onMove}
          dragged={dragged}
          onDrag={onDrag}
        />
        <button type="button" className="iconButton small" aria-label="Open a notebook or paper" title={`Open a notebook or paper (${commandKey()}+P)`} onClick={() => onSwitching("here")}>
          <Plus />
        </button>
      </div>
      {/* Not in the row, which small screens hide. */}
      {switching && (
        <TabSwitcher
          entries={offered}
          folders={folders ?? []}
          folderId={folderId}
          loading={loading}
          before={open.recent.findLast((id) => !shown.includes(id) && open.tabs.includes(id))}
          beside={switching === "beside"}
          onOpen={onOpen}
          onNew={onNew}
          onClose={() => onSwitching(null)}
        />
      )}
    </>
  );
}

/** Lies over the writing while a tab is dragged. */
export function DropSides({ onDrop }: { onDrop: (side: Side) => void }) {
  const [over, setOver] = useState<Side | null>(null);
  return (
    <div className="nbDrop">
      {(["left", "right"] as const).map((side) => (
        <div
          key={side}
          className={over === side ? "over" : ""}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(side);
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(event) => {
            event.preventDefault();
            onDrop(side);
          }}
        >
          <span>{side === "left" ? "Show on the left" : "Show on the right"}</span>
        </div>
      ))}
    </div>
  );
}
