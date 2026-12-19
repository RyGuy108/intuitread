"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { client, vaultUrl, type Folder, type PaperSummary } from "@/lib/api";
import { refreshPaperTitles } from "@/lib/paper-titles";

type Selection = { kind: "all" } | { kind: "unfiled" } | { kind: "folder"; id: string };

export function Library() {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [papers, setPapers] = useState<PaperSummary[]>([]);
  const [selection, setSelection] = useState<Selection>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const targetFolder = selection.kind === "folder" ? selection.id : null;

  const load = useCallback(async () => {
    try {
      const [folderList, paperList] = await Promise.all([
        client.folders(),
        client.papers({ q: query.trim() || undefined }),
      ]);
      setFolders(folderList);
      setPapers(paperList);
      setError(null);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [query]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const visible = useMemo(() => {
    if (selection.kind === "all") return papers;
    if (selection.kind === "unfiled") return papers.filter((p) => !p.folder_id);
    const inside = new Set([selection.id, ...descendants(folders, selection.id)]);
    return papers.filter((p) => p.folder_id && inside.has(p.folder_id));
  }, [folders, papers, selection]);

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

  const unfiledCount = papers.filter((p) => !p.folder_id).length;

  return (
    <div className="library">
      <aside className="folderPane" aria-label="Folders">
        <Link className="brand" href="/">
          <svg viewBox="0 0 32 32" aria-hidden width="22" height="22">
            <rect width="32" height="32" rx="8" fill="currentColor" />
            <path d="M10 9.5h12M10 14h12M10 18.5h7" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
            <rect x="8.5" y="21" width="15" height="3.6" rx="1.2" fill="#ffd84d" />
          </svg>
          IntuitRead
        </Link>
        <ul className="folderTree">
          <li>
            <button
              className={selection.kind === "all" ? "active" : ""}
              onClick={() => setSelection({ kind: "all" })}
            >
              All papers <span className="count">{papers.length}</span>
            </button>
          </li>
          <li>
            <button
              className={selection.kind === "unfiled" ? "active" : ""}
              onClick={() => setSelection({ kind: "unfiled" })}
            >
              Unfiled <span className="count">{unfiledCount}</span>
            </button>
          </li>
        </ul>
        <div className="paneHead">
          <p className="label">Folders</p>
          <button
            className="iconButton"
            aria-label="New folder"
            title="New folder"
            onClick={() => {
              const name = window.prompt(
                targetFolder ? "New folder inside the selected folder:" : "New folder name:",
              );
              if (name?.trim()) void run("Creating folder…", () => client.createFolder(name.trim(), targetFolder));
            }}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {folders.length === 0 ? (
          <p className="paneHint">Make folders for a chapter, a course or a review.</p>
        ) : (
          <FolderTree
            folders={folders}
            parentId={null}
            selected={selection.kind === "folder" ? selection.id : null}
            counts={papers}
            onSelect={(id) => setSelection({ kind: "folder", id })}
            onDropPaper={(paperId, folderId) =>
              void run("Moving…", () => client.updatePaper(paperId, { folder_id: folderId }))
            }
          />
        )}
        <a className="vaultLink" href={vaultUrl()} download>
          Export all notes for Obsidian
        </a>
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
        <header className="listHead">
          <h1 id="library-heading">{heading}</h1>
          {selection.kind === "folder" && (
            <span className="folderActions">
              <button
                className="textButton"
                onClick={() => {
                  const current = folders.find((f) => f.id === selection.id);
                  const name = window.prompt("Rename folder:", current?.name);
                  if (name?.trim()) void run("Renaming…", () => client.renameFolder(selection.id, name.trim()));
                }}
              >
                Rename
              </button>
              <button
                className="textButton danger"
                onClick={() => {
                  if (window.confirm("Delete this folder? Its papers move up a level; nothing is deleted.")) {
                    void run("Deleting folder…", async () => {
                      await client.deleteFolder(selection.id);
                      setSelection({ kind: "all" });
                    });
                  }
                }}
              >
                Delete folder
              </button>
            </span>
          )}
          <input
            className="search"
            type="search"
            aria-label="Search titles and summaries"
            placeholder="Search titles and summaries"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </header>

        <form
          className="addBar"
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
            Add a paper by link
          </label>
          <input
            id="import-link"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="Paste an arXiv link, DOI or PDF link"
            autoComplete="off"
          />
          <button className="primaryButton" type="submit" disabled={!!busy || !link.trim()}>
            Add paper
          </button>
          <button type="button" className="secondaryButton" onClick={() => fileInput.current?.click()}>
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
        </form>
        <p className="addHint">
          Or drop PDFs anywhere on this page. {targetFolder ? `They go into ${heading}.` : "They go to Unfiled."}
        </p>

        {busy && <p className="status" role="status">{busy}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        {visible.length === 0 ? (
          <div className="empty">
            {papers.length === 0 ? (
              <>
                <p className="emptyTitle">Your library is empty</p>
                <p>Add the first paper you need to read: paste its arXiv link above or upload the PDF.</p>
              </>
            ) : query ? (
              <p>No papers match “{query}”.</p>
            ) : (
              <p>No papers here yet. Drag a paper onto this folder in the sidebar to file it.</p>
            )}
          </div>
        ) : (
          <ol className="paperList">
            {visible.map((paper) => (
              <li
                key={paper.id}
                draggable
                onDragStart={(event) => event.dataTransfer.setData("text/x-paper", paper.id)}
              >
                <div className="paperText">
                  <Link className="paperTitle" href={`/papers/${paper.id}`}>
                    {paper.title}
                  </Link>
                  <p className="meta">
                    {[
                      paper.authors.slice(0, 3).join(", ") + (paper.authors.length > 3 ? " et al." : ""),
                      paper.year,
                      paper.venue,
                      `${paper.page_count} ${paper.page_count === 1 ? "page" : "pages"}`,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                </div>
                <div className="rowActions">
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
                      {folderOptions(folders).map(({ folder, depth }) => (
                        <option key={folder.id} value={folder.id}>
                          {"\u2003".repeat(depth)}
                          {folder.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="iconButton danger"
                    aria-label={`Delete ${paper.title}`}
                    title="Delete paper"
                    onClick={() => {
                      if (window.confirm(`Delete “${paper.title}” and all its notes?`)) {
                        void run("Deleting…", () => client.deletePaper(paper.id));
                      }
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden>
                      <path
                        d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
        {dragging && (
          <div className="dropOverlay" aria-hidden>
            <p>Drop PDFs to add them{targetFolder ? ` to ${heading}` : ""}</p>
          </div>
        )}
      </section>
    </div>
  );
}

function FolderTree({
  folders,
  parentId,
  selected,
  counts,
  onSelect,
  onDropPaper,
}: {
  folders: Folder[];
  parentId: string | null;
  selected: string | null;
  counts: PaperSummary[];
  onSelect: (id: string) => void;
  onDropPaper: (paperId: string, folderId: string) => void;
}) {
  const children = folders.filter((f) => f.parent_id === parentId);
  const [over, setOver] = useState<string | null>(null);
  if (!children.length) return null;
  return (
    <ul className="folderTree">
      {children.map((folder) => (
        <li key={folder.id}>
          <button
            className={`${selected === folder.id ? "active" : ""} ${over === folder.id ? "dropTarget" : ""}`}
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
            {folder.name}
            <span className="count">
              {counts.filter((p) => p.folder_id && [folder.id, ...descendants(folders, folder.id)].includes(p.folder_id)).length}
            </span>
          </button>
          <FolderTree
            folders={folders}
            parentId={folder.id}
            selected={selected}
            counts={counts}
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
