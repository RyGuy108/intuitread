"use client";

import { useMemo, useState } from "react";

import { client, type OutsideSource, type WebLink } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import { folderTree } from "@/lib/notebook-notes";
import { workKey, type CitedWork } from "@/lib/notebook-citations";
import { workOf, writeClip, type Clip } from "@/lib/notebook-clips";
import { figureOf, paperObjects } from "@/lib/notebook-figures";
import { plainCitation } from "@/lib/notebook-schema";
import { folders as folderStore, libraryPapers, outsideSources, websites } from "@/lib/notebook-store";
import type { PaperObject } from "@/lib/objects";
import { related } from "@/lib/open-list";
import { siteName } from "@/lib/web-links";

import { Dialog } from "./dialog";
import { withoutLabel } from "./gallery-panel";
import { ChevronDown, More, Plus, Search } from "./icons";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { findWorks } from "./notebook-cite-menu";
import type { Place } from "./notebook-nodes";
import { OutsideSourceDialog } from "./outside-source";

const FIRST = 30;

/** What can be cited: papers with their figures, tables and equations, and sources from outside. */
export function ReferencesPanel({
  folderId,
  cited,
  onInsert,
  onOpen,
  onError,
}: {
  folderId: string | null;
  /** The keys of the works in the notebook. */
  cited: ReadonlySet<string>;
  onInsert: (clip: Clip) => void;
  onOpen: (place: Place) => void;
  onError: (caught: unknown) => void;
}) {
  const papers = libraryPapers.use();
  const sources = outsideSources.use();
  const links = websites.use();
  const folders = folderStore.use();
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"folder" | "cited" | "all">(folderId ? "folder" : "all");
  const [opened, setOpened] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ source?: OutsideSource; query?: string } | null>(null);
  const [removing, setRemoving] = useState<OutsideSource | null>(null);
  const [whole, setWhole] = useState(false);

  const research = folderPath(folders ?? [], folderId)[0]?.name;
  const scoped = useMemo(() => {
    const inside = folderId ? folderTree(folderId, folders ?? []) : null;
    // A search looks in all of the research, up to its outermost folder.
    const near = related(papers ?? [], (paper) => paper.folder_id, folders ?? [], folderId);
    if (q.trim() || show === "all") return near;
    return (show === "cited" ? (papers ?? []) : near).filter((paper) => (show === "cited" ? cited.has(workKey({ paperId: paper.id })) : paper.folder_id && inside?.has(paper.folder_id)));
  }, [papers, folders, folderId, show, q, cited]);
  const shownPapers = useMemo(() => findWorks(scoped, q), [scoped, q]);
  const shownSources = findWorks((sources ?? []).filter((source) => show !== "cited" || !!q.trim() || cited.has(workKey({ sourceId: source.id }))), q);
  const kept = new Set((sources ?? []).map((source) => source.source_url));
  const pages = (links ?? []).filter((link) => !kept.has(link.url));
  const shownLinks = show === "cited" && !q.trim() ? [] : findWorks(pages.map((link) => ({ link, title: `${link.title ?? ""} ${link.url}`, authors: [], year: null })), q).map(({ link }) => link);

  async function citeLink(link: WebLink) {
    try {
      const details = await client.lookUpSource(link.url).catch(() => null);
      const source = await client.addOutsideSource({
        ...(details ?? {}),
        title: details?.title || link.title || link.url,
        venue: details?.venue ?? link.site,
        entry_type: details?.entry_type ?? "webpage",
        source_url: link.url,
        details_source: null,
      });
      outsideSources.set((all) => [source, ...(all ?? [])]);
      onInsert({ type: "citation", sourceId: source.id, work: workOf(source) });
    } catch (caught) {
      onError(caught);
    }
  }

  const dragCite = (work: CitedWork, ids: { paperId?: string; sourceId?: string }) => (event: React.DragEvent) => {
    const snapshot = workOf(work);
    writeClip(event.dataTransfer, { type: "citation", ...ids, work: snapshot }, plainCitation({ work: snapshot, page: null }));
    event.dataTransfer.effectAllowed = "copy";
  };

  return (
    <div className="nbReferencesPanel">
      <div className="nbSearch">
        <Search />
        <input type="search" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search papers and sources" aria-label="Search papers and sources" />
      </div>
      <div className="nbRefHead">
        <select aria-label="Show" value={show} onChange={(event) => setShow(event.target.value as typeof show)}>
          {folderId && <option value="folder">This notebook’s folder</option>}
          <option value="all">{research ? `All of ${research}` : "Whole library"}</option>
          <option value="cited">Cited in this notebook</option>
        </select>
        <button type="button" className="button small" onClick={() => setAdding({ query: "" })}>
          <Plus /> Outside source
        </button>
      </div>
      <div className="nbNoteList">
        {!!shownPapers.length && <p className="nbListHead">Papers</p>}
        {shownPapers.slice(0, whole ? undefined : FIRST).map((paper) => (
          <section key={paper.id} className="nbRef" draggable onDragStart={dragCite(paper, { paperId: paper.id })}>
            <button type="button" className="nbRefTitle" title="Open the paper beside this notebook" onClick={() => onOpen({ paperId: paper.id, page: null, quote: null })}>
              <MathText text={paper.title} />
            </button>
            <p className="nbRefBy">{authorsAndYear(paper.authors, paper.year)}</p>
            <div className="nbRefActions">
              <button type="button" className="button small" onClick={() => onInsert({ type: "citation", paperId: paper.id, work: workOf(paper) })}>
                Cite
              </button>
              <button type="button" className="textButton quiet" aria-expanded={opened === paper.id} onClick={() => setOpened(opened === paper.id ? null : paper.id)}>
                Figures, tables and equations <ChevronDown />
              </button>
            </div>
            {opened === paper.id && <Objects paper={paper} onInsert={onInsert} onOpen={onOpen} onError={onError} />}
          </section>
        ))}
        {!whole && shownPapers.length > FIRST && (
          <button type="button" className="textButton" onClick={() => setWhole(true)}>
            Show all {shownPapers.length} papers
          </button>
        )}
        {!!shownSources.length && <p className="nbListHead">Outside sources</p>}
        {shownSources.map((source) => (
          <section key={source.id} className="nbRef" draggable onDragStart={dragCite(source, { sourceId: source.id })}>
            <p className="nbRefTitle">
              <MathText text={source.title} />
            </p>
            <p className="nbRefBy">
              {source.authors.length ? authorsAndYear(source.authors, source.year) : [source.venue, source.year].filter(Boolean).join(", ") || "No author"}
            </p>
            <div className="nbRefActions">
              <button type="button" className="button small" onClick={() => onInsert({ type: "citation", sourceId: source.id, work: workOf(source) })}>
                Cite
              </button>
              {(source.source_url ?? source.doi) && (
                <a className="textButton quiet" href={source.source_url ?? `https://doi.org/${source.doi}`} target="_blank" rel="noreferrer">
                  Open
                </a>
              )}
              <Menu
                label={`More for ${source.title}`}
                buttonClassName="iconButton small"
                button={<More />}
                align="end"
                items={[
                  { label: "Edit details", onSelect: () => setAdding({ source }) },
                  { label: "Delete", danger: true, onSelect: () => setRemoving(source) },
                ]}
              />
            </div>
          </section>
        ))}
        {!!shownLinks.length && <p className="nbListHead">Websites you saved</p>}
        {shownLinks.map((link) => (
          <section key={link.id} className="nbRef">
            <p className="nbRefTitle">{link.title ?? link.url}</p>
            <p className="nbRefBy">{siteName(link)}</p>
            <div className="nbRefActions">
              <button type="button" className="button small" onClick={() => void citeLink(link)}>
                Cite
              </button>
              <a className="textButton quiet" href={link.url} target="_blank" rel="noreferrer">
                Open
              </a>
            </div>
          </section>
        ))}
        {papers && !shownPapers.length && !shownSources.length && !shownLinks.length && (
          <p className="nbEmpty">
            {q.trim() ? (
              <>
                Nothing in your library matches.{" "}
                <button type="button" className="textButton" onClick={() => setAdding({ query: q })}>
                  Look it up as an outside source
                </button>
              </>
            ) : show === "cited" ? (
              "Nothing is cited here yet. Type @ while you write to cite a paper."
            ) : (
              "No papers here yet."
            )}
          </p>
        )}
      </div>
      {adding && (
        <OutsideSourceDialog
          source={adding.source}
          query={adding.query}
          onClose={() => setAdding(null)}
          onSave={(saved) => {
            outsideSources.set((all) => (adding.source ? (all ?? []).map((each) => (each.id === saved.id ? saved : each)) : [saved, ...(all ?? [])]));
            if (!adding.source) onInsert({ type: "citation", sourceId: saved.id, work: workOf(saved) });
            setAdding(null);
          }}
        />
      )}
      {removing && (
        <Dialog title="Delete this source?" onClose={() => setRemoving(null)}>
          <p>
            “{removing.title}” is taken off your list of sources. Citations that are in your notebooks already stay as they are.
          </p>
          <div className="detailsActions">
            <button type="button" className="button" onClick={() => setRemoving(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="button danger"
              onClick={() => {
                client.deleteOutsideSource(removing.id).then(() => {
                  outsideSources.set((all) => (all ?? []).filter((each) => each.id !== removing.id));
                }, onError);
                setRemoving(null);
              }}
            >
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Objects({
  paper,
  onInsert,
  onOpen,
  onError,
}: {
  paper: CitedWork;
  onInsert: (clip: Clip) => void;
  onOpen: (place: Place) => void;
  onError: (caught: unknown) => void;
}) {
  const [objects, setObjects] = useState<PaperObject[] | null | "failed">(null);
  const [asked, setAsked] = useState(false);
  if (!asked) {
    setAsked(true);
    paperObjects(paper.id).then(setObjects, () => setObjects("failed"));
  }
  if (objects === null) {
    return (
      <p className="hint" role="status">
        <span className="spinner" aria-hidden /> Looking through the paper…
      </p>
    );
  }
  if (objects === "failed" || !objects.length) {
    return <p className="hint">{objects === "failed" ? "The paper’s PDF could not be opened." : "No figure, table or numbered equation was found in its text."}</p>;
  }
  const work = workOf(paper);
  return (
    <ul className="nbObjects">
      {objects.map((object) => (
        <li key={`${object.label}-${object.page}`}>
          <button type="button" className="nbObject" title={`Open page ${object.page}`} onClick={() => onOpen({ paperId: paper.id, page: object.page, quote: null })}>
            <strong>{object.label}</strong> {object.caption ? withoutLabel(object.caption, object.label) : `Page ${object.page}`}
          </button>
          <span>
            <button type="button" className="textButton" onClick={() => onInsert({ type: "citation", paperId: paper.id, page: object.page, object: object.label, work })}>
              Cite
            </button>
            <button
              type="button"
              className="textButton quiet"
              onClick={() =>
                void figureOf(paper.id, object, work).then(
                  (figure) => (figure ? onInsert({ type: "figure", ...figure }) : onError(new Error(`${object.label} couldn’t be cut out of the PDF. Snip it on its page instead.`))),
                  onError,
                )
              }
            >
              Insert picture
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}
