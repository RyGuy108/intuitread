"use client";

import { useEffect, useRef, useState } from "react";

import type { Side } from "@/lib/notebook-tabs";

import { Close, Plus, Search } from "./icons";
import { commandKey } from "./notebook-switcher";

export interface NotebookTab {
  id: string;
  title: string;
}

/** A row of tabs for the notebooks that are open. A tab can be dragged to another place in the row, or
 * onto the writing to show it on that side. */
export function NotebookTabs({
  tabs,
  shown,
  active,
  lead,
  dragged,
  onDrag,
  onOpen,
  onClose,
  onMove,
  onNew,
  onSwitch,
}: {
  tabs: NotebookTab[];
  /** Those in view. */
  shown: string[];
  active: string;
  lead: React.ReactNode;
  dragged: string | null;
  onDrag: (id: string | null) => void;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, to: string) => void;
  onNew: () => void;
  onSwitch: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    row.current?.querySelector(".inUse")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);
  return (
    <div className="nbTabRow">
      {lead}
      <div ref={row} className="nbTabList" role="group" aria-label="Open notebooks">
        {tabs.map(({ id, title }) => (
          <div
            key={id}
            className={`nbTab ${shown.includes(id) ? "shown" : ""} ${id === active ? "inUse" : ""} ${dragged && over === id && dragged !== id ? "target" : ""}`}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", title);
              // Chrome gives up the drag when the page changes while it starts.
              setTimeout(() => onDrag(id), 0);
            }}
            onDragEnd={() => {
              onDrag(null);
              setOver(null);
            }}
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
              onDrag(null);
              setOver(null);
            }}
            // The middle button closes a tab, as in a browser.
            onAuxClick={(event) => event.button === 1 && onClose(id)}
            onMouseDown={(event) => event.button === 1 && event.preventDefault()}
          >
            <button type="button" aria-current={id === active ? "page" : undefined} title={title} onClick={() => onOpen(id)}>
              {title}
            </button>
            <button type="button" className="iconButton small" aria-label={`Close ${title}`} title="Close" onClick={() => onClose(id)}>
              <Close />
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="iconButton small" aria-label="New notebook" title="New notebook" onClick={onNew}>
        <Plus />
      </button>
      <button type="button" className="iconButton nbSwitcherButton" aria-label="Go to a notebook" title={`Go to a notebook (${commandKey()}+P)`} onClick={onSwitch}>
        <Search />
      </button>
    </div>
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
