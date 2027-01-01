"use client";

import { useEffect, useMemo, useRef } from "react";

import { folders as folderStore, notebooks, startNotebook } from "@/lib/notebook-store";

import { Check, ChevronDown } from "./icons";
import { OpenList } from "./open-list";

/** A button that opens the notebooks of this research: to go to another one, or to start one. */
export function NotebookPicker({
  folderId,
  current,
  last,
  open,
  onOpen,
  label,
  className,
  children,
  align = "start",
  onChoose,
  onError,
}: {
  folderId: string | null;
  /** The one in use, which is named and not offered. */
  current?: string;
  /** The one that was last used here. It comes first, so that Enter goes on with it. */
  last?: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  label: string;
  className: string;
  /** What the button shows before its arrow. */
  children?: React.ReactNode;
  align?: "start" | "end";
  onChoose: (notebookId: string) => void;
  onError: (caught: unknown) => void;
}) {
  const all = notebooks.use();
  const folders = folderStore.use();
  const root = useRef<HTMLDivElement>(null);
  const entries = useMemo(
    () => (all ?? []).filter(({ id }) => id !== current).map((each) => ({ id: each.id, title: each.title || "Untitled notebook", by: "", folderId: each.folder_id })),
    [all, current],
  );
  const now = all?.find(({ id }) => id === current);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      // The button it shares a split button with closes it itself.
      const own = root.current?.closest(".splitButton") ?? root.current;
      if (!own?.contains(event.target as Node)) onOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open, onOpen]);

  function choose(id: string) {
    onOpen(false);
    onChoose(id);
  }
  return (
    <div
      className="nbPicker"
      ref={root}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        onOpen(false);
        root.current?.querySelector<HTMLButtonElement>(":scope > button")?.focus();
      }}
    >
      <button type="button" className={className} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => onOpen(!open)}>
        {children}
        <ChevronDown />
      </button>
      {open && (
        <div className={`nbPickerList align-${align}`} role="dialog" aria-label={label}>
          {now && (
            <p className="nbPickerNow">
              <Check /> <span>{now.title || "Untitled notebook"}</span>
            </p>
          )}
          <OpenList
            entries={entries}
            folders={folders ?? []}
            folderId={folderId}
            loading={!all || !folders}
            before={last}
            beforeIs="Last used here"
            label="Notebooks"
            placeholder="Find a notebook, or name a new one"
            autoFocus
            onOpen={choose}
            onNew={(title) => void startNotebook(title, folderId).then((made) => choose(made.id), onError)}
          />
        </div>
      )}
    </div>
  );
}
