"use client";

import Link from "next/link";
import { memo, useState } from "react";

import { readyPaper } from "@/lib/ahead";
import { exportUrl, READING_STATUS, type Folder, type PaperSummary, type ReadingStatus } from "@/lib/api";
import { researchOf } from "@/lib/folder-path";
import { authorLine } from "@/lib/format";
import { canOpenWindows } from "@/lib/windows";

import { ChevronDown, DocIcon, FolderIcon, More, Pencil } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { paperCount } from "./paper-selection";
import { AddedAt, WhySavedForm } from "./why-saved";

export const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

const STATUS_ORDER: ReadingStatus[] = ["not_started", "in_progress", "read"];

export function StatusBadge({ status }: { status: ReadingStatus }) {
  return (
    <span className={`statusBadge status-${status}`}>
      <span className="statusDot" aria-hidden />
      {READING_STATUS[status]}
    </span>
  );
}

export const PAPER_DRAG = "text/x-paper";
/** The choice in a paper's folder list that makes a folder; real choices are folder IDs. */
const NEW_FOLDER = "new";

/** Dragging several papers shows how many are being carried, not just the row under the pointer. */
export function startPaperDrag(event: React.DragEvent, ids: string[], papers: PaperSummary[]) {
  event.dataTransfer.setData(PAPER_DRAG, ids.join("\n"));
  // A whole row would cover the folders that it is dragged to.
  const label = document.createElement("div");
  label.className = "dragCount";
  label.textContent = ids.length > 1 ? paperCount(ids.length) : (papers.find(({ id }) => id === ids[0])?.title ?? paperCount(1));
  document.body.append(label);
  event.dataTransfer.setDragImage(label, -10, -10);
  setTimeout(() => label.remove(), 0);
}

/** What is done with what is dropped, by the kind that it was dragged as. */
export type Drops = Record<string, (ids: string[]) => void>;
/** A folder that papers and notebooks are dropped on. It stands out while they are over it. */
export function useDrop(takes?: Drops) {
  const [over, setOver] = useState(false);
  const kindOf = (event: React.DragEvent) => Object.keys(takes ?? {}).find((kind) => event.dataTransfer.types.includes(kind));
  const handlers = takes && {
    onDragOver: (event: React.DragEvent) => {
      if (!kindOf(event)) return;
      event.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (event: React.DragEvent) => {
      const kind = kindOf(event);
      setOver(false);
      if (!kind) return;
      event.preventDefault(); // Firefox would follow the title's link
      takes[kind](event.dataTransfer.getData(kind).split("\n"));
    },
  };
  return { over, handlers };
}

/** What can be done to one paper from its row. */
export interface RowActions {
  toggle: (id: string) => void;
  /** Dragging a selected row carries the whole selection. */
  drag: (event: React.DragEvent, id: string) => void;
  move: (id: string, folderId: string | null) => void;
  /** Make a folder, then move the paper into it. */
  moveToNew: (id: string) => void;
  /** Put a copy in the folder of another research, with notes of its own. */
  copy: (id: string, folderId: string) => void;
  /** Open it in its own window. */
  window: (id: string) => void;
  /** Show its reference, to copy or save. */
  cite: (id: string, title: string) => void;
  /** Save why the paper was saved. */
  why: (id: string, note: string) => Promise<unknown>;
  /** Put it in a team folder. */
  share: (id: string) => void;
  status: (id: string, status: ReadingStatus) => void;
  remove: (id: string) => void;
}

type Mode = "move" | "copy" | "why" | "delete" | null;

export interface PaperProps {
  paper: PaperSummary;
  selected: boolean;
  folderName: string;
  options: Array<{ folder: Folder; depth: number }>;
  /** False where there can be no teams. */
  canShare: boolean;
  actions: React.RefObject<RowActions | null>;
}

function MoveChoice({ paper, options, actions, onDone }: Pick<PaperProps, "paper" | "options" | "actions"> & { onDone: () => void }) {
  return (
    <label>
      <span className="visuallyHidden">Folder for {paper.title}</span>
      <select
        autoFocus
        value={paper.folder_id ?? ""}
        onBlur={onDone}
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
        }}
        onChange={(event) => {
          onDone();
          if (event.target.value === NEW_FOLDER) actions.current?.moveToNew(paper.id);
          else actions.current?.move(paper.id, event.target.value || null);
        }}
      >
        <option value="">Unfiled</option>
        {options.map(({ folder, depth }) => (
          <option key={folder.id} value={folder.id}>
            {"\u2003".repeat(depth)}
            {folder.name}
          </option>
        ))}
        <option value={NEW_FOLDER}>New folder…</option>
      </select>
    </label>
  );
}

/** The folders of other researches: within one, a paper is in one place. */
const elsewhere = (paper: PaperSummary, options: PaperProps["options"]) => {
  const folders = options.map(({ folder }) => folder);
  const own = researchOf(folders, paper.folder_id);
  return own ? options.filter(({ folder }) => researchOf(folders, folder.id) !== own) : [];
};

function CopyChoice({ paper, options, actions, onDone }: Parameters<typeof MoveChoice>[0]) {
  return (
    <label>
      <span className="visuallyHidden">Another folder for {paper.title}</span>
      <select
        autoFocus
        value=""
        onBlur={onDone}
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
        }}
        onChange={(event) => {
          onDone();
          actions.current?.copy(paper.id, event.target.value);
        }}
      >
        <option value="" disabled>
          Also add to…
        </option>
        {elsewhere(paper, options).map(({ folder, depth }) => (
          <option key={folder.id} value={folder.id}>
            {"\u2003".repeat(depth)}
            {folder.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The folder a paper is in, or the choice of one. */
function Place({ mode, onMode, children, ...rest }: Pick<PaperProps, "paper" | "options" | "actions"> & { mode: Mode; onMode: (mode: Mode) => void; children: React.ReactNode }) {
  const onDone = () => onMode(null);
  return mode === "move" ? <MoveChoice {...rest} onDone={onDone} /> : mode === "copy" ? <CopyChoice {...rest} onDone={onDone} /> : children;
}

/** The menu of a paper, or the question that one of its items asks. */
function PaperMenu({ paper, options, canShare, actions, mode, onMode }: Pick<PaperProps, "paper" | "options" | "canShare" | "actions"> & { mode: Mode; onMode: (mode: Mode) => void }) {
  if (mode === "delete") {
    return (
      <span className="confirm" role="group" aria-label="Delete this paper and its notes?">
        <span>Delete with its notes?</span>
        <button className="button small danger" autoFocus onClick={() => actions.current?.remove(paper.id)}>
          Delete
        </button>
        <button className="button small" onClick={() => onMode(null)}>
          Cancel
        </button>
      </span>
    );
  }
  const research = researchOf(
    options.map(({ folder }) => folder),
    paper.folder_id,
  );
  return (
    <Menu
      label={`Actions for ${paper.title}`}
      buttonClassName="iconButton small"
      button={<More />}
      align="end"
      items={[
        ...(canOpenWindows()
          ? [{ label: "Open in its own window", hint: "To read beside another paper", onSelect: () => actions.current?.window(paper.id) }, "divider" as const]
          : []),
        { label: "Move to folder…", onSelect: () => onMode("move") },
        ...(paper.folder_id && options.some(({ folder, depth }) => !depth && folder.id !== research)
          ? [{ label: "Also add to another folder…", hint: "A copy with its own notes", onSelect: () => onMode("copy") }]
          : []),
        { label: paper.saved_note ? "Edit why I saved it…" : "Add why I saved it…", onSelect: () => onMode("why") },
        ...(canShare ? [{ label: "Share with team…", onSelect: () => actions.current?.share(paper.id) }] : []),
        "divider",
        { label: "Cite…", hint: "Copy its reference, or save BibTeX or RIS", onSelect: () => actions.current?.cite(paper.id, paper.title) },
        { label: "Export notes as Markdown", onSelect: () => void (window.location.href = exportUrl(paper.id)) },
        "divider",
        ...STATUS_ORDER.map((status) => ({
          label: `Mark ${READING_STATUS[status].toLowerCase()}`,
          checked: paper.reading_status === status,
          onSelect: () => actions.current?.status(paper.id, status),
        })),
        "divider",
        { label: "Delete paper", danger: true, onSelect: () => onMode("delete") },
      ]}
    />
  );
}

/** Its title, who wrote it, and why it was saved. */
function PaperText({ paper, actions, mode, onMode }: Pick<PaperProps, "paper" | "actions"> & { mode: Mode; onMode: (mode: Mode) => void }) {
  return (
    <>
      <Link
        className="paperTitle"
        href={`/papers/${paper.id}`}
        onMouseEnter={() => readyPaper(paper.id, paper.last_page ?? 1)}
        onFocus={() => readyPaper(paper.id, paper.last_page ?? 1)}
      >
        <MathText text={paper.title} />
      </Link>
      <span className="authors">
        {authorLine(paper.authors, paper.year)}
        {paper.venue && <span className="venue">{paper.venue}</span>}
      </span>
      {mode === "why" ? (
        <WhySavedForm label={`Why you saved ${paper.title}`} initial={paper.saved_note} autoFocus onSave={async (note) => actions.current?.why(paper.id, note)} onClose={() => onMode(null)} />
      ) : (
        paper.saved_note && (
          <span className="savedNote" title={paper.saved_note}>
            {paper.saved_note}
          </span>
        )
      )}
    </>
  );
}

/** Drawn again only when something about this paper changes: a library can have hundreds. */
export const PaperRow = memo(function PaperRow({ paper, selected, folderName, options, canShare, actions }: PaperProps) {
  const [mode, setMode] = useState<Mode>(null);
  return (
    // Dragged from anywhere, but not while something is being written in it.
    <tr
      data-paper-id={paper.id}
      className={selected ? "selected" : ""}
      draggable={mode === null}
      onDragStart={(event) => actions.current?.drag(event, paper.id)}
    >
      <td className="selectCol">
        {/* The cell handles the pointer, so a drag can run down the column; this handles the keyboard. */}
        <input type="checkbox" aria-label={`Select ${paper.title}`} checked={selected} onChange={() => actions.current?.toggle(paper.id)} />
      </td>
      <td className="titleCell">
        <PaperText paper={paper} actions={actions} mode={mode} onMode={setMode} />
      </td>
      <td className="folderCol">
        <Place paper={paper} options={options} actions={actions} mode={mode} onMode={setMode}>
          <span className={paper.folder_id ? "" : "muted"}>{folderName}</span>
        </Place>
      </td>
      <td className="statusCol">
        <StatusBadge status={paper.reading_status} />
      </td>
      <td className="date">
        <AddedAt at={paper.created_at} />
      </td>
      <td className="date openedCol">{paper.last_opened_at ? DATE_FORMAT.format(new Date(paper.last_opened_at)) : "—"}</td>
      <td className="actionsCol">
        <PaperMenu paper={paper} options={options} canShare={canShare} actions={actions} mode={mode} onMode={setMode} />
      </td>
    </tr>
  );
});

/** A paper among what was used last: with the start of the reader's own summary, when there is one. */
export const RecentPaperRow = memo(function RecentPaperRow({ paper, used, folderName, options, canShare, actions }: Omit<PaperProps, "selected"> & { used: string }) {
  const [mode, setMode] = useState<Mode>(null);
  const [summary, setSummary] = useState(false);
  return (
    <tr draggable={mode === null && !summary} onDragStart={(event) => actions.current?.drag(event, paper.id)}>
      <td className="titleCell">
        <div className="recentName">
          <DocIcon />
          <div>
            {mode === "why" ? (
              <PaperText paper={paper} actions={actions} mode={mode} onMode={setMode} />
            ) : (
              <Link className="paperTitle" href={`/papers/${paper.id}`} onMouseEnter={() => readyPaper(paper.id, paper.last_page ?? 1)} onFocus={() => readyPaper(paper.id, paper.last_page ?? 1)}>
                <MathText text={paper.title} />
              </Link>
            )}
            {paper.summary_start && (
              <button type="button" className="textButton mySummary" aria-expanded={summary} onClick={() => setSummary(!summary)}>
                <Pencil /> My summary <ChevronDown />
              </button>
            )}
            {summary && (
              <div className="summaryStart">
                <Markdown text={paper.summary_start} />
                <Link href={`/papers/${paper.id}?summary=1`}>Open my summary</Link>
              </div>
            )}
          </div>
        </div>
      </td>
      <td className="typeCol">Paper</td>
      <td className="folderCol">
        <Place paper={paper} options={options} actions={actions} mode={mode} onMode={setMode}>
          <span className={paper.folder_id ? "" : "muted"}>{folderName}</span>
        </Place>
      </td>
      <td className="date usedCol">{used}</td>
      <td className="actionsCol">
        <PaperMenu paper={paper} options={options} canShare={canShare} actions={actions} mode={mode} onMode={setMode} />
      </td>
    </tr>
  );
});

/** How far a paper has been read, once it has been opened. */
function Progress({ paper }: { paper: PaperSummary }) {
  if (!paper.last_page || !paper.page_count || paper.reading_status !== "in_progress") return null;
  return (
    <span className="paperProgress" title={`Page ${paper.last_page} of ${paper.page_count}`}>
      <span style={{ width: `${Math.min(100, (paper.last_page / paper.page_count) * 100)}%` }} />
    </span>
  );
}

/** The same paper as a card, for the grid. */
export const PaperCard = memo(function PaperCard({ paper, selected, folderName, options, canShare, actions }: PaperProps) {
  const [mode, setMode] = useState<Mode>(null);
  return (
    <li data-paper-id={paper.id} className={`paperCard ${selected ? "selected" : ""}`} draggable={mode === null} onDragStart={(event) => actions.current?.drag(event, paper.id)}>
      <header>
        <StatusBadge status={paper.reading_status} />
        <span className="selectCol">
          <input type="checkbox" aria-label={`Select ${paper.title}`} checked={selected} onChange={() => actions.current?.toggle(paper.id)} />
        </span>
      </header>
      <PaperText paper={paper} actions={actions} mode={mode} onMode={setMode} />
      <footer>
        {mode !== "delete" && (
          <Place paper={paper} options={options} actions={actions} mode={mode} onMode={setMode}>
            <span className="cardFolder">
              <FolderIcon /> <span>{folderName}</span>
            </span>
          </Place>
        )}
        <PaperMenu paper={paper} options={options} canShare={canShare} actions={actions} mode={mode} onMode={setMode} />
      </footer>
      <Progress paper={paper} />
    </li>
  );
});

/** All about one paper, beside the columns. */
export function PaperPreview({ paper, folderName, options, canShare, actions }: Omit<PaperProps, "selected">) {
  const [mode, setMode] = useState<Mode>(null);
  return (
    <div className="columnPreview">
      <PaperText paper={paper} actions={actions} mode={mode} onMode={setMode} />
      <Progress paper={paper} />
      <dl>
        <dt>Status</dt>
        <dd>
          <StatusBadge status={paper.reading_status} />
        </dd>
        <dt>Folder</dt>
        <dd>
          <Place paper={paper} options={options} actions={actions} mode={mode} onMode={setMode}>
            {folderName}
          </Place>
        </dd>
        <dt>Pages</dt>
        <dd>{paper.last_page ? `${paper.last_page} of ${paper.page_count}` : paper.page_count}</dd>
        <dt>Added</dt>
        <dd>
          <AddedAt at={paper.created_at} />
        </dd>
        {paper.last_opened_at && (
          <>
            <dt>Opened</dt>
            <dd>{DATE_FORMAT.format(new Date(paper.last_opened_at))}</dd>
          </>
        )}
      </dl>
      <div className="previewActions">
        <Link className="button primary" href={`/papers/${paper.id}`}>
          {paper.last_page ? "Continue reading" : "Read"}
        </Link>
        <PaperMenu paper={paper} options={options} canShare={canShare} actions={actions} mode={mode} onMode={setMode} />
      </div>
    </div>
  );
}
