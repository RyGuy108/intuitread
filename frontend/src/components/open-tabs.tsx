"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { pauseDrawing } from "@/lib/draw-order";
import { folderPath, researchOf } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import type { Workspace } from "@/lib/library-view";
import { folders as folderStore, libraryPapers, notebooks, startNotebook } from "@/lib/notebook-store";
import { inOrderOfUse, keepTabs, moveTab, openTabs, pairOf, paperIn, paperTab, tabGroups, tabsOf, withoutTab, type OpenTabs, type Side } from "@/lib/notebook-tabs";
import type { Entry } from "@/lib/open-list";
import { screenHref } from "@/lib/passage-link";

import { Close, DocIcon, NotebookIcon, OneSide, Plus, Separate } from "./icons";
import { MathText } from "./math-text";
import { MenuAt, type MenuItem } from "./menu";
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

interface Tab {
  id: string;
  title: string;
  /** Its folder, for two that go by the same name. */
  place?: string;
}

/** Where a tab can be shown: on a side, by itself, or, for one of a pair, apart from the other. */
export type Arrangement = Side | "alone" | "apart";

interface TabListProps {
  /** Each by itself, or two that belong side by side. */
  groups: Tab[][];
  /** Those in view. */
  shown: string[];
  active: string;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, to: string) => void;
  onArrange: (id: string, how: Arrangement) => void;
  dragged: string | null;
  onDrag: (id: string | null) => void;
}

/** Tabs with a cross each, and a pair as one. A tab can be dragged to another place in the row, or out of it. */
function TabList({ groups, shown, active, onOpen, onClose, onMove, onArrange, dragged, onDrag }: TabListProps) {
  const row = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const asked = menu && groups.flat().find(({ id }) => id === menu.id);
  const count = groups.flat().length;
  const from = groups.findIndex((group) => group.some(({ id }) => id === dragged));
  useEffect(() => {
    row.current?.querySelector(".inUse")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, count]);
  const done = () => {
    onDrag(null);
    setOver(null);
  };
  const items = (id: string): Array<MenuItem | "divider"> => {
    const pair = groups.find((group) => group.length > 1 && group.some((tab) => tab.id === id));
    const other = pair?.find((tab) => tab.id !== id);
    const inPlace = shown.length > 1 && shown.indexOf(id);
    const sides: MenuItem[] = [
      { label: "Show on the left", icon: <OneSide />, disabled: inPlace === 0, onSelect: () => onArrange(id, "left") },
      { label: "Show on the right", icon: <OneSide right />, disabled: inPlace === 1, onSelect: () => onArrange(id, "right") },
    ];
    return [
      ...(count > 1 && shown.length ? sides : []),
      ...(shown.length > 1 || !shown.includes(id) ? [{ label: shown.length ? "Show alone" : "Open alone", icon: paperIn(id) ? <DocIcon /> : <NotebookIcon />, onSelect: () => onArrange(id, "alone") }] : []),
      ...(other ? [{ label: "Separate", hint: `From “${other.title}”`, icon: <Separate />, onSelect: () => onArrange(id, "apart") }] : []),
      ...(count > 1 ? (["divider"] as const) : []),
      { label: "Close", icon: <Close />, onSelect: () => onClose(id) },
    ];
  };
  const drawn = ({ id, title, place }: Tab) => (
    <div
      key={id}
      className={`openTab ${shown.includes(id) ? "shown" : ""} ${id === active ? "inUse" : ""} ${paperIn(id) ? "" : "ofNotebook"}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Its name isn’t text to put in the writing.
        event.dataTransfer.setData("application/x-intuitread-tab", id);
        // Chrome gives up the drag when the page changes while it starts.
        setTimeout(() => onDrag(id), 0);
      }}
      onDragEnd={done}
      // The middle button closes a tab, as in a browser.
      onAuxClick={(event) => event.button === 1 && onClose(id)}
      onMouseDown={(event) => event.button === 1 && event.preventDefault()}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ id, x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        // Not every keyboard has a key for this menu, and a Mac gives this one no meaning.
        if (event.key !== "F10" || !event.shiftKey) return;
        event.preventDefault();
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setMenu({ id, x: left, y: bottom + 4 });
      }}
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
  );
  return (
    <>
      <div ref={row} className={`tabStrip ${dragged ? "dragging" : ""}`} role="group" aria-label="Open notebooks and papers">
        {groups.map((group, at) => {
          const [{ id }] = group;
          const both = group.length > 1;
          const target = dragged && over === id && from !== at ? `target ${from < at ? "after" : ""}` : "";
          return (
            <div
              key={id}
              className={`tabTile ${both ? "pair" : ""} ${group.some((tab) => shown.includes(tab.id)) ? "shown" : ""} ${target}`}
              role={both ? "group" : undefined}
              aria-label={both ? `${group.map(({ title }) => title).join(" and ")}, side by side` : undefined}
              onDragOver={(event) => {
                if (!dragged) return;
                event.preventDefault();
                setOver(id);
              }}
              onDragLeave={() => setOver((now) => (now === id ? null : now))}
              onDrop={(event) => {
                if (!dragged) return;
                event.preventDefault();
                onMove(dragged, id);
                done();
              }}
            >
              {group.map(drawn)}
              {both && (
                <button type="button" className="iconButton small apart" aria-label="Separate these two" title="Separate: two tabs again" onClick={() => onArrange(group.some((tab) => tab.id === active) ? active : id, "apart")}>
                  <Separate />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {menu && asked && <MenuAt at={menu} label={asked.title} items={items(menu.id)} onClose={() => setMenu(null)} />}
    </>
  );
}

export type Switching = "here" | "beside" | null;

/** The row over papers and notebooks: all that is open, and a way to open more. */
export function OpenTabsRow({
  open,
  shown,
  active,
  folderId,
  named,
  lead,
  onOpen,
  onNew,
  onClose,
  onMove,
  onArrange,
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
  /** What one of them is called, when that is known better than from the lists. */
  named: { id: string; title: string } | null;
  lead?: React.ReactNode;
  onOpen: (id: string, beside: boolean) => void;
  onNew: (title: string, beside: boolean) => void;
  onClose: (id: string) => void;
  onMove: (id: string, to: string) => void;
  onArrange: (id: string, how: Arrangement) => void;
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
  const titled = open.tabs.flatMap((id) => {
    const name = (named?.id === id ? named.title : known.get(id)?.title) ?? (shown.includes(id) ? (paperIn(id) ? "Paper" : "Notebook") : null);
    return name ? [{ id, title: name }] : [];
  });
  const tabs = new Map(
    titled.map((tab) => {
      const alike = titled.some((other) => other.id !== tab.id && other.title === tab.title);
      return [tab.id, alike ? { ...tab, place: folderPath(folders ?? [], known.get(tab.id)?.folderId ?? null).at(-1)?.name ?? "no folder" } : tab];
    }),
  );
  const groups = tabGroups(open)
    .map((group) => group.flatMap((id) => tabs.get(id) ?? []))
    .filter((group) => group.length);
  return (
    <>
      <div className="tabRow">
        {lead}
        <TabList groups={groups} shown={shown} active={active} onOpen={(id) => onOpen(id, false)} onClose={onClose} onMove={onMove} onArrange={onArrange} dragged={dragged} onDrag={onDrag} />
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

/** The first tab, which leads to the library. */
export const LibraryTab = ({ href, title, current = false }: { href: string; title?: string; current?: boolean }) => (
  <Link href={href} className="libraryTab" title={title} aria-current={current ? "page" : undefined} onNavigate={current ? undefined : pauseDrawing}>
    Library
  </Link>
);

/** The row over the library: what is open in the workspace that is shown, as it was left. */
export function WorkspaceTabs({
  workspace,
  folderId,
  address,
  onError,
}: {
  workspace: Workspace;
  /** The open folder, where a new notebook goes. */
  folderId: string | null;
  /** The library's own address, to come back to. */
  address: string;
  onError: (message: string) => void;
}) {
  const router = useRouter();
  const entries = useEntries();
  const folders = folderStore.use();
  const [open, setOpen] = useState(openTabs);
  const [dragged, setDragged] = useState<string | null>(null);
  const [switching, setSwitching] = useState<Switching>(null);
  const here = useMemo(() => {
    const near = new Set(workspace === undefined || !folders ? [] : entries.filter((each) => researchOf(folders, each.folderId) === workspace).map(({ id }) => id));
    return tabsOf(open, (id) => near.has(id));
  }, [open, entries, folders, workspace]);

  const change = (next: OpenTabs) => {
    keepTabs(next);
    setOpen(next);
  };
  const go = (id: string, [first, second]: string[] = [id]) => {
    keepTabs({ ...open, recent: [...open.recent.filter((each) => each !== id), id] });
    router.push(screenHref(first, second, address ? new URLSearchParams({ back: address }) : ""));
  };
  return (
    <nav className="workspaceTabs" aria-label="Open in this workspace" data-tour="tabs">
      <OpenTabsRow
        open={here}
        shown={NONE}
        active=""
        folderId={folderId}
        named={null}
        lead={<LibraryTab href={address ? `/?${address}` : "/"} current />}
        onOpen={(id) => go(id, pairOf(open, id))}
        onNew={(title) => void startNotebook(title, folderId).then((made) => go(made.id), (caught: Error) => onError(caught.message))}
        onClose={(id) => change(withoutTab(open, id))}
        onMove={(id, to) => change({ ...open, tabs: moveTab(open, id, to) })}
        onArrange={(id, how) => (how === "apart" ? change({ ...open, pairs: open.pairs.filter((pair) => !pair.includes(id)) }) : go(id))}
        dragged={dragged}
        onDrag={setDragged}
        switching={switching}
        onSwitching={setSwitching}
      />
    </nav>
  );
}
const NONE: string[] = [];

/** Lies over both sides while a tab is dragged, and lights up the one it would land on. */
export function DropSides({ says, onDrop }: { says: (side: Side) => string; onDrop: (side: Side) => void }) {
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
          <span>{says(side)}</span>
        </div>
      ))}
    </div>
  );
}
