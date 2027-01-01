"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { READING_STATUS, type ReadingStatus } from "@/lib/api";
import { combine, edgeScroll, rangeOf, rowsBetween, type CombineMode } from "@/lib/multi-select";
import { choicesFrom, type FolderOption } from "./folder-choices";
import { ChevronDown, Close, Download, FolderIcon, Plus, QuoteIcon, Stack, Tray } from "./icons";
import { Menu } from "./menu";

/** Mouse travel, in pixels, before a press counts as a drag rather than a click. */
const DRAG_START = 4;
const INTERACTIVE = "a, button, input, select, textarea, label, [role=menu], .confirm";
const TYPING = "input:not([type=checkbox]), textarea, select, [contenteditable=true]";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PaperSelection {
  ids: ReadonlySet<string>;
  /** The box being drawn, in window coordinates. */
  box: Box | null;
  /** A drag is changing the selection right now. */
  selecting: boolean;
  /** The reader asked to delete the selection and has not confirmed yet. */
  confirming: boolean;
  setConfirming: (value: boolean) => void;
  toggle: (id: string) => void;
  selectAll: () => void;
  clear: () => void;
  /** Spread on the element that holds the list. */
  areaProps: {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
    onMouseDown: (event: React.MouseEvent<HTMLElement>) => void;
  };
}

/**
 * Finder-style selection for the paper list. A row dragged from anywhere goes to a folder, with the
 * other selected ones. Press below the list and drag to select every paper the box touches; drag down
 * the checkboxes to do the same, also by touch. Click selects one, Command or Ctrl adds, Shift extends.
 * Rows carry `data-paper-id`.
 *
 * `scope` names the list being shown. Changing it drops the selection, so an action never reaches
 * papers that are out of sight.
 */
export function usePaperSelection(order: string[], scope: string, enabled: boolean): PaperSelection {
  const [state, setState] = useState<{ scope: string; ids: ReadonlySet<string> }>({ scope, ids: new Set() });
  const [box, setBox] = useState<Box | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const anchor = useRef<string | null>(null);
  const holdsMouse = useRef(false);
  const stopGesture = useRef<(() => void) | null>(null);

  if (state.scope !== scope) {
    setState({ scope, ids: new Set() });
    setConfirming(false);
  }

  const ids = useMemo(() => new Set(order.filter((id) => state.ids.has(id))), [order, state.ids]);

  function select(next: ReadonlySet<string>) {
    setState({ scope, ids: next });
    // The question names a number of papers, so it must be asked again when that changes.
    setConfirming(false);
  }

  function toggle(id: string) {
    anchor.current = id;
    select(combine(ids, [id], "toggle"));
  }

  useEffect(() => () => stopGesture.current?.(), []);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.defaultPrevented || target?.closest?.(`${TYPING}, [role=menu]`)) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "a") {
        if (!order.length) return;
        event.preventDefault();
        setState({ scope, ids: new Set(order) });
        setConfirming(false);
      } else if (event.key === "Escape" && ids.size) {
        if (confirming) setConfirming(false);
        else setState({ scope, ids: new Set() });
      } else if ((event.key === "Delete" || event.key === "Backspace") && ids.size) {
        event.preventDefault();
        setConfirming(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, order, scope, ids, confirming]);

  function onPointerDown(event: React.PointerEvent<HTMLElement>) {
    holdsMouse.current = false;
    if (!enabled || event.button !== 0 || !event.isPrimary) return;
    // Control-click opens the context menu on a Mac.
    if (event.ctrlKey && /mac/i.test(navigator.platform)) return;
    const area = event.currentTarget;
    const target = event.target as HTMLElement;
    // A website among the papers is not selected, and a press on it can carry it to a folder.
    if (target.closest("[data-link-id]")) return;
    const onCheckbox = !!target.closest(".selectCol");
    if (!onCheckbox) {
      // A finger on the list scrolls it; only the checkboxes select by touch.
      if (event.pointerType !== "mouse" || target.closest(INTERACTIVE)) return;
      if (target !== area && !target.closest(".paperTable, .paperGrid")) return;
    }

    const row = target.closest<HTMLElement>("[data-paper-id]")?.dataset.paperId ?? null;
    const extend = event.shiftKey;
    const add = event.metaKey || event.ctrlKey;
    const before = ids;
    // Dragging a row carries it to a folder instead (the browser's own drag).
    const carries = !onCheckbox && row !== null;
    let mode: CombineMode = extend || add ? "toggle" : "replace";
    if (onCheckbox) mode = row !== null && before.has(row) ? "remove" : "add";

    const startX = event.clientX + window.scrollX;
    const startY = event.clientY + window.scrollY;
    const pointer = event.pointerId;
    let x = event.clientX;
    let y = event.clientY;
    let moved = false;
    let frame = 0;

    const update = () => {
      const top = startY - window.scrollY;
      const left = startX - window.scrollX;
      const rows = [...area.querySelectorAll<HTMLElement>("[data-paper-id]")].flatMap((element) => {
        const { top, bottom, left: from, right: to } = element.getBoundingClientRect();
        // Cards lie side by side, and the box can pass by some of a row.
        if (!onCheckbox && (to < Math.min(left, x) || from > Math.max(left, x))) return [];
        return [{ id: element.dataset.paperId ?? "", top, bottom }];
      });
      select(combine(before, rowsBetween(rows, top, y), mode));
      if (!onCheckbox) {
        const edges = area.getBoundingClientRect();
        const toX = Math.min(Math.max(x, edges.left), edges.right);
        setBox({
          left: Math.min(left, toX),
          top: Math.min(top, y),
          width: Math.abs(toX - left),
          height: Math.abs(y - top),
        });
      }
    };
    const scrollAtEdge = () => {
      const step = edgeScroll(y, window.innerHeight);
      const from = window.scrollY;
      if (step) window.scrollBy(0, step);
      if (window.scrollY !== from) update();
      frame = requestAnimationFrame(scrollAtEdge);
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointer) return;
      x = move.clientX;
      y = move.clientY;
      if (!moved) {
        if (carries || Math.hypot(x + window.scrollX - startX, y + window.scrollY - startY) < DRAG_START) return;
        moved = true;
        setSelecting(true);
        frame = requestAnimationFrame(scrollAtEdge);
      }
      update();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("dragstart", stop);
      stopGesture.current = null;
      setBox(null);
      setSelecting(false);
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointer) return;
      stop();
      if (moved) {
        if (row) anchor.current = row;
        return;
      }
      if (row === null) {
        if (!extend && !add) select(new Set());
        return;
      }
      if (extend) {
        select(combine(before, rangeOf(order, anchor.current, row), "add"));
        return;
      }
      anchor.current = row;
      select(combine(before, [row], onCheckbox || add ? "toggle" : "replace"));
    };
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === pointer) stop();
    };

    stopGesture.current?.();
    stopGesture.current = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("dragstart", stop);
    if (!carries) {
      holdsMouse.current = true;
      // Leave the search box, so Command-A and Delete act on the papers.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
  }

  return {
    ids,
    box,
    selecting,
    confirming: confirming && ids.size > 0,
    setConfirming,
    toggle,
    selectAll: () => select(new Set(order)),
    clear: () => select(new Set()),
    areaProps: {
      onPointerDown,
      // Without this the drag would also select the text it passes over.
      onMouseDown: (event) => {
        if (holdsMouse.current) event.preventDefault();
      },
    },
  };
}

export function SelectAll({ selection, total }: { selection: PaperSelection; total: number }) {
  const all = total > 0 && selection.ids.size === total;
  const some = selection.ids.size > 0 && !all;
  return (
    <input
      type="checkbox"
      aria-label="Select all papers in this list"
      checked={all}
      ref={(element) => {
        if (element) element.indeterminate = some;
      }}
      onChange={() => (all ? selection.clear() : selection.selectAll())}
    />
  );
}

export const paperCount = (count: number) => `${count} ${count === 1 ? "paper" : "papers"}`;

/** What can be done to every selected paper, floating over the bottom of the list. */
export function SelectionBar({
  selection,
  options,
  from,
  disabled,
  onMove,
  onMoveToNew,
  onShare,
  onCite,
  onExportNotes,
  onStatus,
  onDelete,
}: {
  selection: PaperSelection;
  options: FolderOption[];
  /** The open folder. */
  from: string | null;
  disabled: boolean;
  onMove: (folderId: string | null) => void;
  /** Make a folder, then move the selection into it. */
  onMoveToNew: () => void;
  /** Put the selection in a team folder. Left out where there can be no teams. */
  onShare?: () => void;
  /** Show the selection as a reference list. */
  onCite: () => void;
  /** Save the notes on the selection as files. */
  onExportNotes: () => void;
  onStatus: (status: ReadingStatus) => void;
  onDelete: () => void;
}) {
  const { own, others } = choicesFrom(options, from);
  const count = selection.ids.size;
  if (!count) return null;
  return (
    <div className={`selectionBar ${selection.selecting ? "passive" : ""}`} role="region" aria-label="Selected papers">
      {selection.confirming ? (
        <span className="confirm" role="group" aria-label={`Delete ${paperCount(count)}?`}>
          <span>
            Delete {paperCount(count)} with {count === 1 ? "its" : "their"} notes and highlights? This can’t be undone.
          </span>
          <button className="button small danger" disabled={disabled} onClick={onDelete}>
            Delete {count}
          </button>
          <button className="button small" autoFocus onClick={() => selection.setConfirming(false)}>
            Cancel
          </button>
        </span>
      ) : (
        <>
          <span className="selectionCount" role="status">
            {count} selected
          </span>
          <Menu
            label="Move selected papers to a folder"
            buttonClassName="button small"
            disabled={disabled}
            button={
              <>
                Move to <ChevronDown />
              </>
            }
            items={[
              { key: "new", label: from ? "New folder…" : "New workspace…", icon: <Plus />, onSelect: onMoveToNew },
              "divider",
              ...own.map(({ folder, depth }) => ({
                key: folder.id,
                label: `${"\u2003".repeat(depth)}${folder.name}`,
                icon: depth ? <FolderIcon /> : <Stack />,
                onSelect: () => onMove(folder.id),
              })),
              ...(own.length ? ["divider" as const] : []),
              ...others.map((folder) => ({ key: folder.id, label: folder.name, icon: <Stack />, onSelect: () => onMove(folder.id) })),
              ...(from ? [{ key: "unfiled", label: "Unfiled", icon: <Tray />, onSelect: () => onMove(null) }] : []),
            ]}
          />
          <Menu
            label="Set status of selected papers"
            buttonClassName="button small"
            disabled={disabled}
            button={
              <>
                Mark as <ChevronDown />
              </>
            }
            items={(Object.keys(READING_STATUS) as ReadingStatus[]).map((status) => ({
              label: READING_STATUS[status],
              onSelect: () => onStatus(status),
            }))}
          />
          <Menu
            label="Export selected papers"
            buttonClassName="button small"
            disabled={disabled}
            button={
              <>
                Export <ChevronDown />
              </>
            }
            items={[
              { label: "Reference list", hint: "In any style, or as BibTeX, RIS or CSV", icon: <QuoteIcon />, onSelect: onCite },
              { label: "Notes as Markdown", hint: count === 1 ? "Highlights, margin notes and your summary" : "A .zip with a file for each paper", icon: <Download />, onSelect: onExportNotes },
            ]}
          />
          {onShare && (
            <button className="button small" disabled={disabled} onClick={onShare}>
              Share with team
            </button>
          )}
          <button className="button small dangerText" disabled={disabled} onClick={() => selection.setConfirming(true)}>
            Delete
          </button>
          <button className="iconButton small" aria-label="Clear selection" title="Clear selection (Esc)" onClick={selection.clear}>
            <Close />
          </button>
        </>
      )}
    </div>
  );
}
