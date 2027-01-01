"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import type { Folder } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { paperIn } from "@/lib/notebook-tabs";
import { byFolders, findEntries, type Entry } from "@/lib/open-list";

import { FolderHead } from "./folder-head";
import { ChevronDown, DocIcon, NotebookIcon, Plus } from "./icons";
import { MathText } from "./math-text";

/** More than this is not read through: a word finds it sooner. */
const MOST = 200;

/** One line of the list: something to open, or what follows it. */
type Row = { kind: "entry"; entry: Entry; place?: string } | { kind: "all"; more: number } | { kind: "new"; title: string };

/**
 * Notebooks and papers to open, from the folder being worked in: what is in it first, then what is in
 * the folders around it, then the rest of its research. Other research is not offered.
 */
export function OpenList({
  entries,
  folders,
  folderId,
  loading,
  before,
  beforeIs = "Open before this",
  label,
  placeholder,
  autoFocus,
  onOpen,
  onNew,
}: {
  /** In the order to offer them in within a folder. */
  entries: Entry[];
  folders: Folder[];
  folderId: string | null;
  /** Not all is known yet: neither which folder things are in, nor whether a name is taken. */
  loading: boolean;
  /** What was in use before this. It comes first when it is of the same research, so that Enter goes back. */
  before?: string;
  /** The heading over that one. */
  beforeIs?: string;
  label: string;
  placeholder: string;
  autoFocus?: boolean;
  onOpen: (id: string, beside: boolean) => void;
  /** Starts a notebook with the name that was typed. Without it, none is offered. */
  onNew?: (title: string, beside: boolean) => void;
}) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [all, setAll] = useState(false);
  const title = q.trim();

  // The headings by the row they stand over, and the rows, which the arrow keys go through.
  const { heads, rows, cut } = useMemo(() => {
    const heads = new Map<number, React.ReactNode>();
    const rows: Row[] = [];
    let cut = 0;
    if (loading) return { heads, rows, cut };
    const add = (found: Entry[], placed: boolean) => {
      const room = Math.max(0, MOST - rows.length);
      cut += Math.max(0, found.length - room);
      for (const entry of found.slice(0, room)) rows.push({ kind: "entry", entry, place: placed ? (folderPath(folders, entry.folderId).at(-1)?.name ?? "In no folder") : undefined });
    };
    if (title) {
      add(findEntries(entries, title, folders, folderId), true);
    } else {
      const own = folderPath(folders, folderId)[0]?.id;
      const last = byFolders(entries, folders, folderId).groups.flatMap((group) => group.entries).find((entry) => entry.id === before);
      if (last) {
        heads.set(0, <h3 className="openListPart">{beforeIs}</h3>);
        add([last], true);
      }
      const { groups, more } = byFolders(last ? entries.filter((entry) => entry !== last) : entries, folders, folderId, all);
      for (const group of groups) {
        if (rows.length < MOST) heads.set(rows.length, <FolderHead path={group.path} within={!!own && group.path[0]?.id === own} />);
        add(group.entries, false);
      }
      if (more) rows.push({ kind: "all", more });
    }
    if (onNew) rows.push({ kind: "new", title });
    return { heads, rows, cut };
  }, [entries, folders, folderId, before, beforeIs, loading, title, all, onNew]);
  const chosen = Math.min(at, rows.length - 1);
  useEffect(() => {
    // The first one is shown with the heading over it.
    if (chosen <= 0) list.current?.scrollTo({ top: 0 });
    else list.current?.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" });
  }, [chosen]);

  function choose(index: number, beside: boolean) {
    const row = rows[index];
    if (row?.kind === "entry") onOpen(row.entry.id, beside);
    else if (row?.kind === "all") {
      setAll(true);
      setAt(index);
    } else if (row) onNew?.(row.title, beside);
  }
  const path = folderPath(folders, folderId);
  const folder = path.at(-1)?.name;
  const nothing = loading
    ? "Loading…"
    : rows.some(({ kind }) => kind === "entry")
      ? null
      : title
        ? path.length
          ? `Nothing in ${path[0].name} has this name.`
          : "Nothing has this name."
        : path.length
          ? `Nothing in ${path[0].name} yet.`
          : "Nothing outside the folders yet.";
  return (
    <div className="openList">
      <input
        autoFocus={autoFocus}
        type="text"
        role="combobox"
        aria-label="Name"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={rows.length ? `${id}-${chosen}` : undefined}
        placeholder={placeholder}
        maxLength={300}
        value={q}
        onChange={(event) => {
          setQ(event.target.value);
          setAt(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (step && rows.length) setAt((chosen + step + rows.length) % rows.length);
          else if (event.key === "Enter") choose(chosen, event.metaKey || event.ctrlKey);
          else return;
          event.preventDefault();
        }}
      />
      <ul ref={list} id={id} role="listbox" aria-label={label}>
        {nothing && (
          <li role="presentation" className="openListNone">
            {nothing}
          </li>
        )}
        {rows.map((row, index) => (
          <OpenRow
            key={row.kind === "entry" ? row.entry.id : row.kind}
            id={`${id}-${index}`}
            head={heads.get(index)}
            row={row}
            folder={folder}
            chosen={index === chosen}
            onOver={() => index !== chosen && setAt(index)}
            onChoose={(beside) => choose(index, beside)}
          />
        ))}
      </ul>
      {!!cut && <p className="hint">{cut.toLocaleString("en-US")} more. Type a part of the name to find them.</p>}
    </div>
  );
}

function OpenRow({
  id,
  head,
  row,
  folder,
  chosen,
  onOver,
  onChoose,
}: {
  id: string;
  head: React.ReactNode;
  row: Row;
  /** The folder that a new notebook goes in. */
  folder: string | undefined;
  chosen: boolean;
  onOver: () => void;
  onChoose: (beside: boolean) => void;
}) {
  return (
    <>
      {head && <li role="presentation">{head}</li>}
      <li
        id={id}
        role="option"
        className={row.kind === "entry" ? undefined : row.kind === "new" ? "openListNew" : "openListMore"}
        aria-selected={chosen}
        onMouseMove={onOver}
        // The keyboard stays with the box above.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => onChoose(event.metaKey || event.ctrlKey)}
      >
        {row.kind === "entry" ? (
          <>
            {paperIn(row.entry.id) ? <DocIcon /> : <NotebookIcon className="ofNotebook" />}
            <span className="openListName">
              <MathText text={row.entry.title} />
              <span className="openListAbout">{[row.entry.by, row.place].filter(Boolean).join(" · ")}</span>
            </span>
          </>
        ) : row.kind === "all" ? (
          <>
            <ChevronDown />
            <span className="openListName">
              All folders
              <span className="openListAbout">{row.more.toLocaleString("en-US")} more</span>
            </span>
          </>
        ) : (
          <>
            <Plus />
            <span className="openListName">
              {row.title ? `New notebook “${row.title}”` : "New notebook"}
              <span className="openListAbout">in {folder ?? "no folder"}</span>
            </span>
          </>
        )}
      </li>
    </>
  );
}
