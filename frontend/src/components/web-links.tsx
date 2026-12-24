"use client";

import Link from "next/link";
import { useState } from "react";

import type { Folder, LinkedPaper, PaperSummary, WebLink } from "@/lib/api";
import { ownedPaper, shortAddress, siteName } from "@/lib/web-links";
import { Close, More } from "./icons";
import { Menu } from "./menu";

/** Papers listed under a website until the reader asks for the rest. */
const FIRST_PAPERS = 8;
/** The choice in the folder list that makes a folder; real choices are folder IDs. */
const NEW_FOLDER = "new";

export interface WebLinkDraft {
  /** Null while it is being added. */
  id: string | null;
  url: string;
  title: string;
  note: string;
  folderId: string | null;
}

/** Websites, each with why it was kept and the papers it links to. */
export function WebLinkList({
  links,
  papers,
  folderName,
  onEdit,
  onRead,
  onDelete,
  onAddPaper,
}: {
  links: WebLink[];
  papers: PaperSummary[];
  /** Names the folder of each; null when they are all in the open one. */
  folderName: ((id: string | null) => string) | null;
  onEdit: (link: WebLink) => void;
  onRead: (link: WebLink) => void;
  onDelete: (link: WebLink) => void;
  /** Adds the paper to the website's folder and resolves to its ID. */
  onAddPaper: (link: WebLink, paper: LinkedPaper) => Promise<string>;
}) {
  return (
    <ul className="webLinks">
      {links.map((link) => (
        <WebLinkRow
          key={link.id}
          link={link}
          papers={papers}
          folder={folderName?.(link.folder_id)}
          onEdit={() => onEdit(link)}
          onRead={() => onRead(link)}
          onDelete={() => onDelete(link)}
          onAddPaper={(paper) => onAddPaper(link, paper)}
        />
      ))}
    </ul>
  );
}

function WebLinkRow({
  link,
  papers,
  folder,
  onEdit,
  onRead,
  onDelete,
  onAddPaper,
}: {
  link: WebLink;
  papers: PaperSummary[];
  folder?: string;
  onEdit: () => void;
  onRead: () => void;
  onDelete: () => void;
  onAddPaper: (paper: LinkedPaper) => Promise<string>;
}) {
  const [deleting, setDeleting] = useState(false);
  const [open, setOpen] = useState(false);
  const title = link.title ?? shortAddress(link.url);
  const count = link.papers.length;
  return (
    <li>
      <div className="webLinkMain">
        <a className="webLinkTitle" href={link.url} target="_blank" rel="noopener noreferrer" title={link.url}>
          {title}
        </a>
        <span className="recordByline">
          <span>{siteName(link)}</span>
          {folder && <span>{folder}</span>}
          {link.status === "pending" && <span role="status">Reading the page…</span>}
        </span>
        {link.note && <p className="webLinkNote">{link.note}</p>}
        {!link.note && link.description && <p className="webLinkAbout">{link.description}</p>}
        {link.status === "failed" && (
          <p className="webLinkAbout">
            IntuitRead couldn’t read this page, so its papers aren’t listed. Some sites don’t allow it. The link still opens in your browser.{" "}
            <button className="textButton" onClick={onRead}>
              Try again
            </button>
          </p>
        )}
        {count > 0 && (
          <button className="textButton" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"} {count === 1 ? "the paper" : `the ${count} papers`} on this page
          </button>
        )}
        {open && <LinkedPapers linked={link.papers} papers={papers} onAdd={onAddPaper} />}
      </div>
      {deleting ? (
        <span className="confirm" role="group" aria-label="Delete this website?">
          <span>Delete this link?</span>
          <button className="button small danger" autoFocus onClick={onDelete}>
            Delete
          </button>
          <button className="button small" onClick={() => setDeleting(false)}>
            Cancel
          </button>
        </span>
      ) : (
        <Menu
          label={`Actions for ${title}`}
          buttonClassName="iconButton small"
          button={<More />}
          align="end"
          items={[
            { label: "Edit or move…", hint: "Title, note and folder", onSelect: onEdit },
            { label: "Read the page again", hint: "Updates the papers it links to", onSelect: onRead },
            "divider",
            { label: "Delete website", danger: true, onSelect: () => setDeleting(true) },
          ]}
        />
      )}
    </li>
  );
}

function LinkedPapers({
  linked,
  papers,
  onAdd,
}: {
  linked: LinkedPaper[];
  papers: PaperSummary[];
  onAdd: (paper: LinkedPaper) => Promise<string>;
}) {
  const [all, setAll] = useState(false);
  // By the paper's link: being added, added (its ID in the library), or why it couldn't be.
  const [adding, setAdding] = useState<Record<string, { busy?: boolean; id?: string; error?: string }>>({});

  async function add(paper: LinkedPaper) {
    const set = (state: { busy?: boolean; id?: string; error?: string }) =>
      setAdding((current) => ({ ...current, [paper.link]: state }));
    set({ busy: true });
    try {
      set({ id: await onAdd(paper) });
    } catch (caught) {
      set({ error: (caught as Error).message });
    }
  }

  return (
    <>
      <ul className="linkedPapers">
        {(all ? linked : linked.slice(0, FIRST_PAPERS)).map((paper) => {
          const state = adding[paper.link] ?? {};
          const owned = ownedPaper(paper, papers)?.id ?? papers.find((p) => p.id === state.id)?.id;
          return (
            <li key={paper.link}>
              <span className="linkedPaperText">
                <a href={paper.link} target="_blank" rel="noopener noreferrer">
                  {paper.label}
                </a>
                {state.error && (
                  <span className="error" role="alert">
                    Couldn’t add it: {state.error}
                  </span>
                )}
              </span>
              {owned ? (
                <Link className="button small" href={`/papers/${owned}`} aria-label={`Read ${paper.label}`}>
                  Read
                </Link>
              ) : (
                <button className="button small" disabled={state.busy} aria-label={`Add ${paper.label}`} onClick={() => void add(paper)}>
                  {state.busy ? "Adding…" : "Add"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {linked.length > FIRST_PAPERS && (
        <button className="textButton" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${linked.length}`}
        </button>
      )}
    </>
  );
}

/** Add a website to a folder, or change one. Stays open, with the reason, if it can't be saved. */
export function WebLinkDialog({
  initial,
  options,
  onSave,
  onClose,
}: {
  initial: WebLinkDraft;
  options: Array<{ folder: Folder; depth: number }>;
  onSave: (draft: WebLinkDraft, newFolder: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const editing = initial.id !== null;
  const [url, setUrl] = useState(initial.url);
  const [title, setTitle] = useState(initial.title);
  const [note, setNote] = useState(initial.note);
  const [folder, setFolder] = useState(initial.folderId ?? "");
  const [folderName, setFolderName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Focus goes back to the button that opened this.
  const [opener] = useState(() => document.activeElement);
  // A folder made just before saving failed is there to pick when trying again.
  const [madeFolder, setMadeFolder] = useState(initial.folderId);
  if (initial.folderId !== madeFolder) {
    setMadeFolder(initial.folderId);
    setFolder(initial.folderId ?? "");
  }
  const ready = !!url.trim() && (folder !== NEW_FOLDER || !!folderName.trim());

  function close() {
    onClose();
    if (opener instanceof HTMLElement) opener.focus();
  }

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      const making = folder === NEW_FOLDER;
      await onSave({ id: initial.id, url: url.trim(), title, note: note.trim(), folderId: making ? null : folder || null }, making ? folderName.trim() : null);
      close();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <div
      className="modalBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="detailsDialog folderDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-link-heading"
        onKeyDown={(event) => {
          // The list behind has keys of its own, such as Delete for the selected papers.
          event.stopPropagation();
          if (event.key === "Escape") close();
        }}
      >
        <div className="equationHead">
          <h2 id="web-link-heading">{editing ? "Edit website" : "Add website"}</h2>
          <button type="button" className="iconButton small" onClick={close} aria-label="Close">
            <Close />
          </button>
        </div>
        {!editing && (
          <p className="folderAbout">
            Keep a page with the papers on its topic. Its title is filled in for you, and any papers it links to are listed so you can
            add them.
          </p>
        )}
        <form
          className="detailsForm"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {editing ? (
            <label className="wide">
              Title
              <input autoFocus value={title} maxLength={300} placeholder={shortAddress(url)} onChange={(event) => setTitle(event.target.value)} />
            </label>
          ) : (
            <label className="wide">
              Web address
              <input
                autoFocus
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={url}
                maxLength={2000}
                placeholder="https://…"
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
          )}
          <label className="wide">
            Folder
            <select value={folder} onChange={(event) => setFolder(event.target.value)}>
              <option value="">Unfiled</option>
              {options.map(({ folder: option, depth }) => (
                <option key={option.id} value={option.id}>
                  {"\u2003".repeat(depth)}
                  {option.name}
                </option>
              ))}
              <option value={NEW_FOLDER}>New folder…</option>
            </select>
          </label>
          {folder === NEW_FOLDER && (
            <label className="wide">
              New folder’s name
              <input
                autoFocus
                value={folderName}
                maxLength={120}
                placeholder="For example, Attention mechanisms"
                onChange={(event) => setFolderName(event.target.value)}
              />
            </label>
          )}
          <label className="wide">
            Note (optional)
            <textarea rows={3} value={note} maxLength={5000} placeholder="Why it is worth keeping" onChange={(event) => setNote(event.target.value)} />
          </label>
          {error && (
            <p className="error wide" role="alert">
              {error}
            </p>
          )}
          <div className="detailsActions wide">
            <button type="button" className="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="button primary" disabled={saving || !ready}>
              {editing ? "Save" : "Add website"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
