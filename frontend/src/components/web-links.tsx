"use client";

import Link from "next/link";
import { useState } from "react";

import type { Folder, LinkedPaper, PaperSummary, WebLink } from "@/lib/api";
import { linkTitle, ownedPaper, shortAddress, siteName } from "@/lib/web-links";
import { Adding } from "./adding";
import { Dialog } from "./dialog";
import { FolderChoices } from "./folder-choices";
import { FolderIcon, GlobeIcon, More } from "./icons";
import { Menu } from "./menu";
import { AddedAt } from "./why-saved";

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

/** Dragged onto a folder, a website moves there. */
export const LINK_DRAG = "text/x-weblink";

/** What can be done to a saved website. */
export interface LinkActions {
  edit: (link: WebLink) => void;
  /** Ask where it goes, and move it there. */
  move: (link: WebLink) => void;
  read: (link: WebLink) => void;
  remove: (link: WebLink) => void;
  /** Adds the paper to the website's folder and resolves to its ID. */
  addPaper: (link: WebLink, paper: LinkedPaper) => Promise<string>;
}

interface WebsiteProps {
  link: WebLink;
  papers: PaperSummary[];
  folderName: string;
  actions: LinkActions;
}

const WebsiteBadge = () => (
  <span className="statusBadge websiteBadge">
    <GlobeIcon /> Website
  </span>
);

const startLinkDrag = (event: React.DragEvent, link: WebLink) => event.dataTransfer.setData(LINK_DRAG, link.id);

/** Its title, its site, why it was kept and the papers it links to. */
function WebsiteText({ link, papers, actions }: Omit<WebsiteProps, "folderName">) {
  const [open, setOpen] = useState(false);
  const count = link.papers.length;
  return (
    <>
      <a className="paperTitle" href={link.url} target="_blank" rel="noopener noreferrer" title={link.url}>
        {linkTitle(link)}
      </a>
      <span className="authors">
        {siteName(link)}
        {link.status === "pending" && (
          <span className="venue" role="status">
            Reading the page…
          </span>
        )}
      </span>
      {link.note && (
        <span className="savedNote" title={link.note}>
          {link.note}
        </span>
      )}
      {link.status === "failed" && (
        <span className="websiteUnread" title="Some sites don’t allow it. The link still opens in your browser.">
          Couldn’t read this page for its papers.{" "}
          <button className="textButton" onClick={() => actions.read(link)}>
            Try again
          </button>
        </span>
      )}
      {count > 0 && (
        <button className="textButton" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide" : "Show"} {count === 1 ? "the paper" : `the ${count} papers`} on this page
        </button>
      )}
      {open && <LinkedPapers linked={link.papers} papers={papers} onAdd={(paper) => actions.addPaper(link, paper)} />}
    </>
  );
}

function WebsiteMenu({ link, actions }: Pick<WebsiteProps, "link" | "actions">) {
  const [deleting, setDeleting] = useState(false);
  if (deleting) {
    return (
      <span className="confirm" role="group" aria-label="Delete this website?">
        <span>Delete this link?</span>
        <button className="button small danger" autoFocus onClick={() => actions.remove(link)}>
          Delete
        </button>
        <button className="button small" onClick={() => setDeleting(false)}>
          Cancel
        </button>
      </span>
    );
  }
  return (
    <Menu
      label={`Actions for ${linkTitle(link)}`}
      buttonClassName="iconButton small"
      button={<More />}
      align="end"
      items={[
        { label: "Edit…", hint: "Title and note", onSelect: () => actions.edit(link) },
        { label: "Move…", hint: "To a folder, or to another workspace", onSelect: () => actions.move(link) },
        { label: "Read the page again", hint: "Updates the papers it links to", onSelect: () => actions.read(link) },
        "divider",
        { label: "Delete website", danger: true, onSelect: () => setDeleting(true) },
      ]}
    />
  );
}

/** A website in the table of papers. It has no reading status; what it is stands there instead. */
export function WebsiteRow({ link, papers, folderName, actions }: WebsiteProps) {
  return (
    <tr data-link-id={link.id} draggable onDragStart={(event) => startLinkDrag(event, link)}>
      <td />
      <td className="titleCell">
        <WebsiteText link={link} papers={papers} actions={actions} />
      </td>
      <td className="folderCol">
        <span className={link.folder_id ? "" : "muted"}>{folderName}</span>
      </td>
      <td className="statusCol">
        <WebsiteBadge />
      </td>
      <td className="date">
        <AddedAt at={link.created_at} />
      </td>
      <td className="date openedCol">—</td>
      <td className="actionsCol">
        <WebsiteMenu link={link} actions={actions} />
      </td>
    </tr>
  );
}

/** The same website as a card, for the grid. */
export function WebsiteCard({ link, papers, folderName, actions }: WebsiteProps) {
  return (
    <li data-link-id={link.id} className="paperCard" draggable onDragStart={(event) => startLinkDrag(event, link)}>
      <header>
        <WebsiteBadge />
      </header>
      <WebsiteText link={link} papers={papers} actions={actions} />
      <footer>
        <span className="cardFolder">
          <FolderIcon /> <span>{folderName}</span>
        </span>
        <WebsiteMenu link={link} actions={actions} />
      </footer>
    </li>
  );
}

/** All about one website, beside the columns. */
export function WebsitePreview({ link, papers, folderName, actions }: WebsiteProps) {
  return (
    <div className="columnPreview">
      <WebsiteText link={link} papers={papers} actions={actions} />
      {link.description && <p>{link.description}</p>}
      <dl>
        <dt>Folder</dt>
        <dd>{folderName}</dd>
        <dt>Added</dt>
        <dd>
          <AddedAt at={link.created_at} />
        </dd>
      </dl>
      <div className="previewActions">
        <a className="button primary" href={link.url} target="_blank" rel="noopener noreferrer">
          Open website
        </a>
        <WebsiteMenu link={link} actions={actions} />
      </div>
    </div>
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
              <span className="suggestionAction">
                {owned ? (
                  <Link className="button small" href={`/papers/${owned}`} aria-label={`Read ${paper.label}`}>
                    Read
                  </Link>
                ) : state.busy ? (
                  <Adding asButton />
                ) : (
                  <button className="button small" aria-label={`Add ${paper.label}`} onClick={() => void add(paper)}>
                    Add
                  </button>
                )}
              </span>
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
  // A folder made just before saving failed is there to pick when trying again.
  const [madeFolder, setMadeFolder] = useState(initial.folderId);
  if (initial.folderId !== madeFolder) {
    setMadeFolder(initial.folderId);
    setFolder(initial.folderId ?? "");
  }
  const ready = !!url.trim() && (folder !== NEW_FOLDER || !!folderName.trim());

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      const making = folder === NEW_FOLDER;
      await onSave({ id: initial.id, url: url.trim(), title, note: note.trim(), folderId: making ? null : folder || null }, making ? folderName.trim() : null);
      onClose();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <Dialog title={editing ? "Edit website" : "Add website"} className="folderDialog" onClose={onClose}>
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
            <FolderChoices options={options} from={initial.folderId} />
            <option value={NEW_FOLDER}>{initial.folderId ? "New folder…" : "New workspace…"}</option>
          </select>
        </label>
        {folder === NEW_FOLDER && (
          <label className="wide">
            {initial.folderId ? "New folder’s name" : "New workspace’s name"}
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
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={saving || !ready}>
            {editing ? "Save" : "Add website"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
