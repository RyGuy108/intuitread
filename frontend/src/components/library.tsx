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

  return (
    <div className="library">
      <aside className="folderPane" aria-label="Folders">
        <p className="label">Library</p>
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
              Unfiled <span className="count">{papers.filter((p) => !p.folder_id).length}</span>
            </button>
          </li>
        </ul>
        <p className="label">Folders</p>
        <FolderTree
          folders={folders}
          parentId={null}
          selected={selection.kind === "folder" ? selection.id : null}
          onSelect={(id) => setSelection({ kind: "folder", id })}
          onDropPaper={(paperId, folderId) =>
            void run("Moving…", () => client.updatePaper(paperId, { folder_id: folderId }))
          }
        />
        <button
          className="textButton"
          onClick={() => {
            const name = window.prompt(
              targetFolder ? "New folder inside the selected folder:" : "New folder name:",
            );
            if (name?.trim()) void run("Creating folder…", () => client.createFolder(name.trim(), targetFolder));
          }}
        >
          + New folder
        </button>
        <a className="textButton" href={vaultUrl()} download>
          Export notes as Markdown (Obsidian vault)
        </a>
      </aside>

      <section className="libraryMain" aria-labelledby="library-heading">
        <div
          className={`dropZone ${dragging ? "dragging" : ""}`}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            setDragging(false);
            void uploadFiles(event.dataTransfer.files);
          }}
        >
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
            <label className="label" htmlFor="import-link">
              Add a paper
            </label>
            <div className="importRow">
              <input
                id="import-link"
                value={link}
                onChange={(event) => setLink(event.target.value)}
                placeholder="arXiv link or ID, DOI, or a link to a PDF"
              />
              <button className="inkButton" type="submit" disabled={!!busy || !link.trim()}>
                Import
              </button>
              <span className="or">or</span>
              <button type="button" className="ghostButton" onClick={() => fileInput.current?.click()}>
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
            </div>
            <p className="hint">
              You can also drop PDFs here.{" "}
              {targetFolder ? `New papers go into “${heading}”.` : "New papers go to Unfiled."}
            </p>
          </form>
        </div>

        {busy && <p className="status" role="status">{busy}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        <div className="listHead">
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
        </div>

        {visible.length === 0 ? (
          <p className="empty">
            {papers.length === 0
              ? "No papers yet. Paste an arXiv link above or upload a PDF to start reading."
              : "Nothing here yet. Drag papers onto a folder to file them."}
          </p>
        ) : (
          <ol className="paperList">
            {visible.map((paper) => (
              <li
                key={paper.id}
                draggable
                onDragStart={(event) => event.dataTransfer.setData("text/x-paper", paper.id)}
              >
                <Link className="paperTitle" href={`/papers/${paper.id}`}>
                  {paper.title}
                </Link>
                <p className="meta">
                  {[
                    paper.authors.slice(0, 3).join(", ") + (paper.authors.length > 3 ? " et al." : ""),
                    paper.year,
                    paper.venue,
                    `${paper.page_count} pages`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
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
                    className="textButton danger"
                    onClick={() => {
                      if (window.confirm(`Delete “${paper.title}” and all its notes?`)) {
                        void run("Deleting…", () => client.deletePaper(paper.id));
                      }
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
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
