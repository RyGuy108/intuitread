"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { client, vaultUrl, type Folder, type PaperSummary } from "@/lib/api";
import { ConfirmButton, InlineInput } from "./inline-controls";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { Download, FolderIcon, Pencil, Plus, Search, Sparkle, Stack, Tray, Upload } from "./icons";
import { ThemePicker } from "./theme-picker";
import { LibraryAssistant } from "./library-assistant";
import { ZoteroImport } from "./zotero-import";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

type SortKey = "title" | "year" | "added";

function compareBy(key: SortKey, a: PaperSummary, b: PaperSummary): number {
  if (key === "title") return a.title.localeCompare(b.title);
  if (key === "year") return (a.year ?? 0) - (b.year ?? 0);
  return a.created_at.localeCompare(b.created_at);
}

type Selection = { kind: "all" } | { kind: "unfiled" } | { kind: "folder"; id: string };

export function Library() {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [papers, setPapers] = useState<PaperSummary[]>([]);
  const [selection, setSelection] = useState<Selection>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "added", dir: -1 });
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [dragging, setDragging] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [zotero, setZotero] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const targetFolder = selection.kind === "folder" ? selection.id : null;

  // Switching folders closes any rename in progress, so a rename can never land on the wrong folder.
  function select(next: Selection) {
    setSelection(next);
    setRenaming(false);
  }

  const load = useCallback(async () => {
    try {
      const [folderList, paperList] = await Promise.all([
        client.folders(),
        client.papers({ q: query.trim() || undefined }),
      ]);
      setFolders(folderList);
      setPapers(paperList);
      setError(null);
      setLoadFailed(false);
    } catch (caught) {
      setError((caught as Error).message);
      setLoadFailed(true);
    } finally {
      setLoaded(true);
    }
  }, [query]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const visible = useMemo(() => {
    let list = papers;
    if (selection.kind === "unfiled") list = papers.filter((p) => !p.folder_id);
    if (selection.kind === "folder") {
      const inside = new Set([selection.id, ...descendants(folders, selection.id)]);
      list = papers.filter((p) => p.folder_id && inside.has(p.folder_id));
    }
    return [...list].sort((a, b) => compareBy(sort.key, a, b) * sort.dir);
  }, [folders, papers, selection, sort]);

  const options = useMemo(() => folderOptions(folders), [folders]);

  function sortHeader(key: SortKey, label: string, className?: string) {
    const active = sort.key === key;
    return (
      <th scope="col" className={className} aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
        <button
          className={`sortButton ${active ? "active" : ""}`}
          onClick={() =>
            setSort(active ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: key === "title" ? 1 : -1 })
          }
        >
          {label}
          <span className="sortArrow" aria-hidden="true">
            {active ? (sort.dir === 1 ? "↑" : "↓") : ""}
          </span>
        </button>
      </th>
    );
  }

  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await action();
      await load();
      void refreshPaperTitles();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    const pdfs = Array.from(files).filter(
      (file) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"),
    );
    if (!pdfs.length) {
      setError("Only PDF files can be added.");
      return;
    }
    await run(`Adding ${pdfs.length === 1 ? pdfs[0].name : `${pdfs.length} PDFs`}…`, async () => {
      for (const file of pdfs) await client.upload(file, targetFolder);
    });
  }

  const heading =
    selection.kind === "all"
      ? "All papers"
      : selection.kind === "unfiled"
        ? "Unfiled"
        : (folders.find((f) => f.id === selection.id)?.name ?? "Folder");

  const count = visible.length;

  return (
    <div className={`library ${assistant ? "withAssistant" : ""}`}>
      <aside className="libSidebar" aria-label="Library">
        <Link className="brand" href="/">
          IntuitRead
        </Link>
        <ul className="navList">
          <li>
            <button
              className={selection.kind === "all" ? "active" : ""}
              aria-current={selection.kind === "all" ? "page" : undefined}
              onClick={() => select({ kind: "all" })}
            >
              <Stack />
              <span className="navLabel">All papers</span>
              <span className="count">{papers.length}</span>
            </button>
          </li>
          <li>
            <button
              className={selection.kind === "unfiled" ? "active" : ""}
              aria-current={selection.kind === "unfiled" ? "page" : undefined}
              onClick={() => select({ kind: "unfiled" })}
            >
              <Tray />
              <span className="navLabel">Unfiled</span>
              <span className="count">{papers.filter((p) => !p.folder_id).length}</span>
            </button>
          </li>
          <li>
            <button
              className={assistant ? "active" : ""}
              aria-expanded={assistant}
              onClick={() => setAssistant((open) => !open)}
              title="Chat with an AI that sees every paper here, and get reading paths"
            >
              <Sparkle />
              <span className="navLabel">Ask your library</span>
            </button>
          </li>
        </ul>

        <div className="sectionHead">
          <h2>Folders</h2>
          <button
            className="iconButton"
            onClick={() => setCreatingFolder(true)}
            aria-label={targetFolder ? "New folder inside this one" : "New folder"}
            title={targetFolder ? "New folder inside this one" : "New folder"}
          >
            <Plus />
          </button>
        </div>
        <FolderTree
          folders={folders}
          parentId={null}
          selected={selection.kind === "folder" ? selection.id : null}
          onSelect={(id) => select({ kind: "folder", id })}
          onDropPaper={(paperId, folderId) =>
            void run("Moving…", () => client.updatePaper(paperId, { folder_id: folderId }))
          }
        />
        {creatingFolder && (
          <InlineInput
            label="New folder name"
            placeholder={targetFolder ? "Folder inside this one" : "Folder name"}
            submitLabel="Add"
            onCancel={() => setCreatingFolder(false)}
            onSubmit={(name) => {
              setCreatingFolder(false);
              void run("Creating folder…", () => client.createFolder(name, targetFolder));
            }}
          />
        )}
        {!folders.length && !creatingFolder && <p className="sidebarHint">Drag papers onto a folder to file them.</p>}

        <div className="sidebarFoot">
          <button className="navLink" onClick={() => setZotero(true)} aria-expanded={zotero}>
            <Upload />
            Import from Zotero
          </button>
          <a
            className="navLink"
            href={vaultUrl()}
            download
            title="Every highlight, margin note and summary as Markdown files, ready to open in Obsidian"
          >
            <Download />
            Export Obsidian vault
          </a>
          <ThemePicker />
        </div>
      </aside>

      <section
        className={`libraryMain ${dragging ? "dragging" : ""}`}
        aria-labelledby="library-heading"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          setDragging(false);
          void uploadFiles(event.dataTransfer.files);
        }}
      >
        <header className="pageHeader">
          {renaming && selection.kind === "folder" ? (
            <InlineInput
              label="Folder name"
              initial={heading}
              onCancel={() => setRenaming(false)}
              onSubmit={(name) => {
                setRenaming(false);
                void run("Renaming…", () => client.renameFolder(selection.id, name));
              }}
            />
          ) : (
            <h1 id="library-heading">
              {heading} <span className="headingCount">{count}</span>
            </h1>
          )}
          {selection.kind === "folder" && !renaming && (
            <span className="folderActions">
              <button className="iconButton" onClick={() => setRenaming(true)} aria-label="Rename folder" title="Rename folder">
                <Pencil />
              </button>
              <ConfirmButton
                label="Delete folder"
                question="Delete this folder? Its papers move up a level."
                onConfirm={() =>
                  void run("Deleting folder…", async () => {
                    await client.deleteFolder(selection.id);
                    select({ kind: "all" });
                  })
                }
              />
            </span>
          )}
          <form
            className="importForm"
            onSubmit={(event) => {
              event.preventDefault();
              if (!link.trim()) return;
              void run("Importing…", async () => {
                await client.importLink(link.trim(), targetFolder);
                setLink("");
              });
            }}
          >
            <label className="visuallyHidden" htmlFor="import-link">
              Import by arXiv ID, DOI or PDF link
            </label>
            <input
              id="import-link"
              value={link}
              onChange={(event) => setLink(event.target.value)}
              placeholder="arXiv ID, DOI or PDF link"
            />
            <button className="button" type="submit" disabled={!!busy || !link.trim()}>
              Import
            </button>
          </form>
          <button type="button" className="button primary" onClick={() => fileInput.current?.click()}>
            <Upload />
            Upload PDF
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files) void uploadFiles(event.target.files);
              event.target.value = "";
            }}
          />
        </header>

        {zotero && (
          <ZoteroImport
            onClose={() => setZotero(false)}
            onImported={(folderId) => {
              void load();
              select({ kind: "folder", id: folderId });
            }}
          />
        )}

        <div className="listToolbar">
          <label className="searchField">
            <Search />
            <span className="visuallyHidden">Search titles and summaries</span>
            <input
              type="search"
              placeholder="Search titles and summaries"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {busy && (
            <span className="status" role="status">
              {busy}
            </span>
          )}
          {error && !(loadFailed && papers.length === 0) && (
            <span className="error" role="alert">
              {error}
            </span>
          )}
          <span className="toolbarHint">
            {targetFolder ? `New papers go into ${heading}.` : "New papers go to Unfiled."} You can also drop PDFs here.
          </span>
        </div>

        {!loaded ? (
          <p className="emptyState small" role="status">
            Loading your library…
          </p>
        ) : loadFailed && papers.length === 0 ? (
          <div className="emptyState" role="alert">
            <h2>Couldn’t reach the IntuitRead server</h2>
            <p>Check that the API is running, then try again.</p>
            <button className="button" onClick={() => void load()}>
              Try again
            </button>
          </div>
        ) : visible.length === 0 ? (
          papers.length === 0 && !query ? (
            <div className="emptyState">
              <h2>No papers yet</h2>
              <p>
                Paste an arXiv ID or DOI into the import field, upload a PDF, or drop PDFs on this page.
              </p>
              <p>Open a paper, then select text or click a paragraph to have it explained.</p>
            </div>
          ) : (
            <p className="emptyState small">
              {query ? `No papers match “${query}”.` : "This folder is empty. Drag papers here from the list, or upload into it."}
            </p>
          )
        ) : (
          <table className="paperTable">
            <thead>
              <tr>
                {sortHeader("title", "Title")}
                {sortHeader("year", "Year", "num year")}
                <th scope="col" className="num pageCount">
                  Pages
                </th>
                {sortHeader("added", "Added", "date")}
                <th scope="col">
                  <span className="visuallyHidden">Folder and actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((paper) => (
                <tr
                  key={paper.id}
                  draggable
                  onDragStart={(event) => event.dataTransfer.setData("text/x-paper", paper.id)}
                >
                  <td className="titleCell">
                    <Link className="paperTitle" href={`/papers/${paper.id}`}>
                      {paper.title}
                    </Link>
                    <span className="authors">
                      {paper.authors.length
                        ? paper.authors.slice(0, 3).join(", ") + (paper.authors.length > 3 ? " et al." : "")
                        : "Unknown authors"}
                      {paper.venue && <span className="venue">{paper.venue}</span>}
                    </span>
                  </td>
                  <td className="num year">{paper.year ?? "—"}</td>
                  <td className="num pageCount">{paper.page_count}</td>
                  <td className="date">{DATE_FORMAT.format(new Date(paper.created_at))}</td>
                  <td className="rowActions">
                    <label>
                      <span className="visuallyHidden">Folder for {paper.title}</span>
                      <select
                        value={paper.folder_id ?? ""}
                        onChange={(event) =>
                          void run("Moving…", () =>
                            event.target.value
                              ? client.updatePaper(paper.id, { folder_id: event.target.value })
                              : client.updatePaper(paper.id, { move_to_root: true }),
                          )
                        }
                      >
                        <option value="">Unfiled</option>
                        {options.map(({ folder, depth }) => (
                          <option key={folder.id} value={folder.id}>
                            {"\u2003".repeat(depth)}
                            {folder.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <ConfirmButton
                      label="Delete"
                      question="Delete this paper and its notes?"
                      onConfirm={() => void run("Deleting…", () => client.deletePaper(paper.id))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {assistant && (
        <LibraryAssistant
          folderId={targetFolder}
          folderName={targetFolder ? heading : null}
          onClose={() => setAssistant(false)}
          onAdded={() => void load()}
        />
      )}
    </div>
  );
}

function FolderTree({
  folders,
  parentId,
  selected,
  onSelect,
  onDropPaper,
}: {
  folders: Folder[];
  parentId: string | null;
  selected: string | null;
  onSelect: (id: string) => void;
  onDropPaper: (paperId: string, folderId: string) => void;
}) {
  const children = folders.filter((f) => f.parent_id === parentId);
  const [over, setOver] = useState<string | null>(null);
  if (!children.length) return null;
  return (
    <ul className="navList folderTree">
      {children.map((folder) => (
        <li key={folder.id}>
          <button
            className={`${selected === folder.id ? "active" : ""} ${over === folder.id ? "dropTarget" : ""}`}
            aria-current={selected === folder.id ? "page" : undefined}
            onClick={() => onSelect(folder.id)}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("text/x-paper")) {
                event.preventDefault();
                setOver(folder.id);
              }
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(event) => {
              const paperId = event.dataTransfer.getData("text/x-paper");
              setOver(null);
              if (paperId) onDropPaper(paperId, folder.id);
            }}
          >
            <FolderIcon />
            <span className="navLabel">{folder.name}</span>
          </button>
          <FolderTree
            folders={folders}
            parentId={folder.id}
            selected={selected}
            onSelect={onSelect}
            onDropPaper={onDropPaper}
          />
        </li>
      ))}
    </ul>
  );
}

function descendants(folders: Folder[], id: string): string[] {
  const direct = folders.filter((f) => f.parent_id === id).map((f) => f.id);
  return direct.flatMap((child) => [child, ...descendants(folders, child)]);
}

function folderOptions(folders: Folder[], parentId: string | null = null, depth = 0) {
  return folders
    .filter((f) => f.parent_id === parentId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((folder): Array<{ folder: Folder; depth: number }> => [
      { folder, depth },
      ...folderOptions(folders, folder.id, depth + 1),
    ]);
}
