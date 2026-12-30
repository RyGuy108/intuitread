"use client";

import { storedLevel } from "@/lib/ahead";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  client,
  READING_STATUS,
  type CheckedPaper,
  type MapProgress,
  type ReadingMap,
  type ReadingMapPreview,
  type ReadingStatus,
} from "@/lib/api";
import { placeByYear } from "@/lib/reading-order";
import { SOURCE_NAMES, listNames } from "@/lib/search-gaps";
import { useOnReturn } from "@/lib/use-on-return";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronUp, Close, FolderIcon, Minus, More, Pencil, Plus, Search, Trash, PeopleIcon } from "./icons";
import { MathText } from "./math-text";
import { ConfirmButton, InlineInput } from "./inline-controls";
import { AskButton, CHAT_COVERS, ListChat, WithListChat } from "./list-chat";
import { Menu } from "./menu";
import { Byline, RecordTitle } from "./paper-record";
import { MapSearchProgress, SearchGaps } from "./search-progress";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

const STARTING: MapProgress = { step: "planning", queries: [], services: {}, unique: null, shortlist: null };

const readCount = (map: ReadingMap) => map.papers.filter((p) => p.reading_status === "read").length;

/** The paper to open next: one already started, or else the first not read yet. */
const nextPaper = (map: ReadingMap) =>
  map.papers.find((p) => p.reading_status === "in_progress") ?? map.papers.find((p) => p.reading_status !== "read");

const readLabel = (map: ReadingMap) =>
  readCount(map) === 0 && nextPaper(map)?.reading_status === "not_started" ? "Start reading" : "Continue reading";

/** Reading maps: start a new one from a topic, or open a saved one. */
export function ReadingMapsHome({
  maps,
  initialTopic,
  onOpen,
  onOpenFolder,
  onChanged,
  onSaved,
}: {
  maps: ReadingMap[];
  initialTopic?: string;
  onOpen: (id: string) => void;
  onOpenFolder: (id: string) => void;
  /** A saved map was renamed or deleted. */
  onChanged: () => void | Promise<void>;
  onSaved: (id: string) => void | Promise<void>;
}) {
  const [topic, setTopic] = useState(initialTopic ?? "");
  const [count, setCount] = useState(5);
  // What the server is doing, while it looks for papers.
  const [search, setSearch] = useState<{ progress: MapProgress; count: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReadingMapPreview | null>(null);
  const topicInput = useRef<HTMLInputElement>(null);
  // The press now under way closes an open menu, so it should not also open the map under it.
  const closesMenu = useRef(false);

  async function generate() {
    if (topic.trim().length < 2) return;
    setSearch({ progress: STARTING, count });
    setError(null);
    try {
      setPreview(
        await client.previewReadingMap(topic.trim(), count, storedLevel(), (progress) => setSearch({ progress, count })),
      );
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setSearch(null);
    }
  }

  if (preview) {
    return (
      <MapPreviewView
        preview={preview}
        onBack={() => setPreview(null)}
        onRetry={() => {
          setPreview(null);
          void generate();
        }}
        onSaved={onSaved}
        onChanged={onChanged}
      />
    );
  }

  return (
    <div className="mapsPage">
      <header className="pageHeader">
        <h1 id="library-heading">Reading maps</h1>
      </header>
      <div className="mapsBody withRail">
        <form
          className="mapCreate"
          onSubmit={(event) => {
            event.preventDefault();
            void generate();
          }}
        >
          <h2 className="formTitle">New reading map</h2>
          <div className="mapFields">
            <label className="mapTopic">
              <span>Topic</span>
              <input
                ref={topicInput}
                autoFocus
                value={topic}
                maxLength={300}
                placeholder="For example: chain-of-thought reasoning in language models"
                onChange={(event) => setTopic(event.target.value)}
              />
            </label>
            <div className="mapCount">
              <span id="map-count-label">Papers</span>
              <div className="stepper" role="group" aria-labelledby="map-count-label">
                <button
                  type="button"
                  className="iconButton small"
                  aria-label="Fewer papers"
                  disabled={count <= 2}
                  onClick={() => setCount((n) => Math.max(2, n - 1))}
                >
                  <Minus />
                </button>
                <output aria-live="polite">{count}</output>
                <button
                  type="button"
                  className="iconButton small"
                  aria-label="More papers"
                  disabled={count >= 12}
                  onClick={() => setCount((n) => Math.min(12, n + 1))}
                >
                  <Plus />
                </button>
              </div>
            </div>
            <button className="button primary" type="submit" disabled={search !== null || topic.trim().length < 2}>
              {search ? "Searching…" : "Find papers"}
            </button>
          </div>
          {search && <MapSearchProgress progress={search.progress} count={search.count} />}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </form>

        <aside className="rail" aria-labelledby="map-method">
          <h2 id="map-method">How a map is made</h2>
          <ol className="methodSteps">
            <li>Your topic is searched in Semantic Scholar, OpenAlex and arXiv.</li>
            <li>The papers that matter most are picked from the results and put in reading order, each with a reason.</li>
            <li>You review the list and save the papers you want.</li>
          </ol>
          <p>Every paper is a real record you can open. Nothing is saved until you choose.</p>
        </aside>

        <section className="mapList" aria-label="Saved reading maps">
          <h2 className="sectionLabel">Saved maps</h2>
          {maps.length === 0 ? (
            <p className="hint">No reading maps yet. Saved maps keep their order and track what you have read.</p>
          ) : (
            <table className="savedTable">
              <thead>
                <tr>
                  <th scope="col">Topic</th>
                  <th scope="col" className="num">Papers</th>
                  <th scope="col" className="progressCol">Read</th>
                  <th scope="col" className="date">Created</th>
                  <th scope="col" className="actionsCol">
                    <span className="visuallyHidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody
                onPointerDownCapture={(event) => {
                  closesMenu.current = !!event.currentTarget.querySelector('[aria-haspopup="menu"][aria-expanded="true"]');
                }}
                onClick={() => {
                  closesMenu.current = false;
                }}
              >
                {maps.map((map) => (
                  <SavedMapRow
                    key={map.id}
                    map={map}
                    searching={search !== null}
                    onOpen={() => {
                      if (!closesMenu.current) onOpen(map.id);
                    }}
                    onOpenFolder={onOpenFolder}
                    onChanged={onChanged}
                    onSearchAgain={() => {
                      setTopic(map.topic);
                      topicInput.current?.focus();
                    }}
                  />
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}

/** One saved map. Clicking the row opens it; the three dots act on it from here. */
function SavedMapRow({
  map,
  searching,
  onOpen,
  onOpenFolder,
  onChanged,
  onSearchAgain,
}: {
  map: ReadingMap;
  searching: boolean;
  onOpen: () => void;
  onOpenFolder: (id: string) => void;
  onChanged: () => void | Promise<void>;
  onSearchAgain: () => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = readCount(map);
  const next = nextPaper(map);
  const folder = map.folder_id;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
      setMode(null);
    }
  }

  return (
    <tr
      className={mode ? "editing" : ""}
      onClick={(event) => {
        // A click that misses the dots, or picks something in their menu, does not open the map.
        if (!mode && !(event.target as Element).closest(".actionsCol")) onOpen();
      }}
    >
      <td colSpan={mode === "rename" ? 5 : undefined}>
        {mode === "rename" ? (
          <InlineInput
            label={`New name for ${map.topic}`}
            initial={map.topic}
            onSubmit={(topic) => {
              if (busy) return;
              if (topic === map.topic) setMode(null);
              else void run(() => client.updateReadingMap(map.id, { topic }));
            }}
            onCancel={() => setMode(null)}
          />
        ) : (
          // Its click opens the map from the row.
          <button className="savedTitle">{map.topic}</button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </td>
      {mode === "delete" && (
        <td className="confirmCell" colSpan={4}>
          <span className="confirm" role="group" aria-label={`Delete ${map.topic}?`}>
            <span>Delete this map? Its papers stay in your library.</span>
            <span className="confirmButtons">
              <button
                className="button small danger"
                autoFocus
                disabled={busy}
                onClick={() => void run(() => client.deleteReadingMap(map.id))}
              >
                Delete
              </button>
              <button className="button small" disabled={busy} onClick={() => setMode(null)}>
                Cancel
              </button>
            </span>
          </span>
        </td>
      )}
      {mode === null && (
        <>
          <td className="num">{map.papers.length}</td>
          <td className="progressCol">
            <span>
              {read} of {map.papers.length}
            </span>
            <Progress done={read} total={map.papers.length} />
          </td>
          <td className="date">{DATE_FORMAT.format(new Date(map.created_at))}</td>
          <td className="actionsCol">
            <Menu
              label={`Actions for ${map.topic}`}
              title="Actions"
              buttonClassName="iconButton small"
              button={<More />}
              align="end"
              items={[
                ...(next
                  ? [
                      {
                        label: readLabel(map),
                        icon: <ArrowRight />,
                        onSelect: () => router.push(`/papers/${next.paper_id}`),
                      },
                    ]
                  : []),
                { label: "Rename", icon: <Pencil />, onSelect: () => setMode("rename") },
                ...(folder ? [{ label: "Show its folder", icon: <FolderIcon />, onSelect: () => onOpenFolder(folder) }] : []),
                { label: "Search this topic again", icon: <Search />, disabled: searching, onSelect: onSearchAgain },
                "divider",
                { label: "Delete map", icon: <Trash />, danger: true, onSelect: () => setMode("delete") },
              ]}
            />
          </td>
        </>
      )}
    </tr>
  );
}

export function Progress({ done, total }: { done: number; total: number }) {
  return (
    <span className="progressBar" aria-hidden>
      <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
    </span>
  );
}

type SaveState = { kind: "adding" } | { kind: "added"; id: string } | { kind: "failed"; message: string };

function MapPreviewView({
  preview,
  onBack,
  onRetry,
  onSaved,
  onChanged,
}: {
  preview: ReadingMapPreview;
  onBack: () => void;
  onRetry: () => void;
  onSaved: (id: string) => void | Promise<void>;
  /** The map was saved after the reader had gone to another page. */
  onChanged: () => void | Promise<void>;
}) {
  const canAdd = (paper: CheckedPaper) => !!(paper.library_paper_id || paper.link);
  // The AI's picks, then the papers it left out; everything below names a paper by its place here.
  const all = useMemo(
    () => [...preview.papers, ...preview.left_out].map((paper, index) => ({ paper, index, year: paper.year })),
    [preview],
  );
  const [chosen, setChosen] = useState<boolean[]>(() => all.map(({ paper, index }) => index < preview.papers.length && canAdd(paper)));
  const [added, setAdded] = useState<number[]>([]);
  const [makeFolder, setMakeFolder] = useState(true);
  const [saving, setSaving] = useState<Record<number, SaveState>>({});
  // Kept for another try, so that it doesn't make the folder twice.
  const folder = useRef<{ id: string; filed: number } | null>(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const listed = placeByYear(
    all.slice(0, preview.papers.length),
    added.map((index) => all[index]),
  );
  const leftOut = all.slice(preview.papers.length).filter(({ index }) => !added.includes(index));
  const picked = listed.filter(({ index }) => chosen[index]);
  const owned = picked.filter(({ paper }) => paper.library_paper_id).length;
  const fresh = picked.length - owned;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      // The folder is made only once a paper needs it, and removed again if nothing landed in it.
      let failed = 0;
      const items: Array<{ paper_id: string; reason: string }> = [];
      // One at a time, in order: each add downloads a PDF, and arXiv asks for gentle traffic.
      for (const { paper, index } of picked) {
        const done = saving[index];
        let id = paper.library_paper_id ?? (done?.kind === "added" ? done.id : null);
        if (!id && paper.link) {
          setSaving((s) => ({ ...s, [index]: { kind: "adding" } }));
          try {
            if (makeFolder && !folder.current) {
              folder.current = { id: (await client.createFolder(preview.topic.slice(0, 120), null)).id, filed: 0 };
            }
            id = (await client.importLink(paper.link, makeFolder ? (folder.current?.id ?? null) : null)).id;
            if (makeFolder && folder.current) folder.current.filed += 1;
            setSaving((s) => ({ ...s, [index]: { kind: "added", id: id! } }));
          } catch (caught) {
            failed += 1;
            setSaving((s) => ({ ...s, [index]: { kind: "failed", message: (caught as Error).message } }));
          }
        }
        // Two records can turn out to be one paper; a map lists it once.
        if (id && !items.some((item) => item.paper_id === id)) items.push({ paper_id: id, reason: paper.reason });
      }
      if (folder.current && !folder.current.filed) {
        await client.deleteFolder(folder.current.id).catch(() => undefined);
        folder.current = null;
      }
      if (!items.length) {
        setError("None of the papers could be added, so the map was not saved.");
        return;
      }
      // Say so while the reader is here to choose: a map without them would look complete.
      if (failed && open.current) {
        setError(
          `${failed} of ${picked.length} papers couldn’t be added, so the map isn’t saved yet. Save again to retry, or untick ${failed === 1 ? "it" : "them"} to save the rest.`,
        );
        return;
      }
      const saved = await client.createReadingMap({ topic: preview.topic, folder_id: folder.current?.id ?? null, items });
      if (open.current) await onSaved(saved.id);
      else await onChanged();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mapsPage">
      <header className="pageHeader">
        <button className="iconButton" onClick={onBack} aria-label="Back to reading maps" title="Back to reading maps">
          <ArrowLeft />
        </button>
        <span className="crumb">New reading map</span>
        <span className="headerSpacer" />
        <button className="button" onClick={onRetry} disabled={busy}>
          Search again
        </button>
      </header>
      <div className={`mapsBody ${preview.left_out.length ? "withRail" : ""}`}>
        <div className="docHead">
          <h1 id="library-heading">{preview.topic}</h1>
          <p>
            {listed.length} papers in reading order, picked from {preview.candidates} found in{" "}
            {listNames(preview.sources.map((s) => SOURCE_NAMES[s] ?? s))}. Untick any you don&apos;t want.
          </p>
          <SearchGaps answered={preview.sources} failed={preview.failed} problems={preview.problems} what="map" />
        </div>
        <div className="mapMain">
        {listed.length === 0 ? (
          <p className="emptyState small">The search found papers, but none fit a reading path. Try a more specific topic.</p>
        ) : (
          <ol className="mapPath choosing">
            {listed.map(({ paper, index }, place) => {
              const status = saving[index];
              const addable = canAdd(paper);
              return (
                <li key={index} className={chosen[index] ? "" : "unpicked"}>
                  <input
                    type="checkbox"
                    aria-label={`Include ${paper.title}`}
                    checked={chosen[index]}
                    disabled={!addable || busy}
                    onChange={(event) => setChosen((c) => c.map((v, i) => (i === index ? event.target.checked : v)))}
                  />
                  <span className="mapStep" aria-hidden>
                    {place + 1}
                  </span>
                  <div className="mapPaper">
                    <RecordTitle title={paper.title} url={paper.url} />
                    <Byline authors={paper.authors} year={paper.year} venue={paper.venue} />
                    {paper.reason && (
                      <span className="recordReason">
                        <MathText text={paper.reason} />
                      </span>
                    )}
                    {status?.kind === "failed" && <span className="error">Couldn&apos;t add: {status.message}</span>}
                    {!addable && <span className="hint">No open PDF to fetch. Open the record to get it.</span>}
                  </div>
                  <span className="mapBadge">
                    {paper.library_paper_id ? (
                      <span>In your library</span>
                    ) : status?.kind === "adding" ? (
                      <span>
                        <span className="spinner" aria-hidden /> Adding
                      </span>
                    ) : status?.kind === "added" ? (
                      <span className="pill ok">
                        <Check /> Added
                      </span>
                    ) : (
                      <span>{SOURCE_NAMES[paper.source] ?? paper.source}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {listed.length > 0 && (
          <div className="mapSaveBar">
            <FolderIcon />
            <div className="mapSaveText">
              <label className="checkLine">
                <input type="checkbox" checked={makeFolder} disabled={busy} onChange={(e) => setMakeFolder(e.target.checked)} />
                Put new papers in a folder named “{preview.topic}”
              </label>
              <span className="hint">
                {fresh} new {fresh === 1 ? "paper" : "papers"}
                {owned ? `, ${owned} already in your library` : ""}
              </span>
            </div>
            <button className="button primary" disabled={busy || picked.length === 0} onClick={() => void save()}>
              {busy ? "Saving…" : `Save ${picked.length} ${picked.length === 1 ? "paper" : "papers"} in order`}
            </button>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        </div>
        {preview.left_out.length > 0 && (
          <aside className="rail" aria-labelledby="left-out">
            <h2 id="left-out">Foundational papers left out</h2>
            {leftOut.length === 0 ? (
              <p>You added all of them to the map.</p>
            ) : (
              <>
                <p>Much of the work on this topic cites these, but they were not picked. Add any you want to read.</p>
                <ul className="leftOut">
                  {leftOut.map(({ paper, index }) => (
                    <li key={index}>
                      <div>
                        <RecordTitle title={paper.title} url={paper.url} />
                        <Byline authors={paper.authors} year={paper.year} venue={paper.venue} />
                        {paper.reason && <span className="hint">{paper.reason}</span>}
                      </div>
                      {canAdd(paper) ? (
                        <button
                          className="button small"
                          disabled={busy}
                          aria-label={`Add ${paper.title} to the map`}
                          onClick={() => {
                            setAdded((indexes) => [...indexes, index]);
                            setChosen((c) => c.map((v, i) => i === index || v));
                          }}
                        >
                          Add
                        </button>
                      ) : (
                        <span className="hint">No open PDF</span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

const MAP_STARTERS = [
  "How do these papers build on each other?",
  "I only have time for two. Which ones?",
  "What should I know before the first paper?",
  "What important work is not on this map?",
  "Find a paper this map is missing and put it in the right place",
];

/** A saved map: the papers in order, each with its reading status. */
export function ReadingMapDetail({
  mapId,
  onBack,
  onChanged,
  onDeleted,
  onShare,
}: {
  mapId: string;
  onBack: () => void;
  onChanged: () => void;
  onDeleted: () => void | Promise<void>;
  /** Put it in a team folder, with its papers. Left out where there can be no teams. */
  onShare?: (map: ReadingMap) => void;
}) {
  const router = useRouter();
  const [map, setMap] = useState<ReadingMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [asking, setAsking] = useState(false);
  // The paper last pointed at from the chat.
  const [pointed, setPointed] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);

  const showPaper = useCallback((id: string) => {
    setPointed(id);
    list.current?.querySelector(`[data-paper="${id}"]`)?.scrollIntoView({ block: "center" });
    // On a narrow window the chat covers the list.
    if (window.matchMedia(CHAT_COVERS).matches) setAsking(false);
  }, []);
  const chatPapers = useMemo(() => (map?.papers ?? []).map((p) => ({ ...p, id: p.paper_id })), [map]);

  const load = useCallback(
    () => client.readingMap(mapId).then(setMap, (caught: Error) => setError(caught.message)),
    [mapId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  useOnReturn(() => void client.readingMap(mapId).then(setMap, () => undefined));

  if (error && !map)
    return (
      <div className="mapsPage">
        <header className="pageHeader">
          <button className="iconButton" onClick={onBack} aria-label="Back to reading maps">
            <ArrowLeft />
          </button>
          <h1 id="library-heading">Reading map</h1>
        </header>
        <p className="emptyState small" role="alert">
          {error}
        </p>
      </div>
    );
  if (!map) return <p className="emptyState small">Loading…</p>;

  const read = readCount(map);
  const next = nextPaper(map);

  async function setStatus(paperId: string, status: ReadingStatus) {
    const before = map?.papers.find((p) => p.paper_id === paperId)?.reading_status;
    const show = (shown: ReadingStatus) =>
      setMap((current) =>
        current && {
          ...current,
          papers: current.papers.map((p) => (p.paper_id === paperId ? { ...p, reading_status: shown } : p)),
        },
      );
    show(status);
    try {
      await client.updatePaper(paperId, { reading_status: status });
      setError(null);
      onChanged();
    } catch (caught) {
      if (before) show(before);
      setError((caught as Error).message);
    }
  }

  /** Save a rename or a new order; the page shows the change at once and rolls back on failure. */
  async function update(change: { topic?: string; paper_ids?: string[] }) {
    if (!map) return;
    const before = map;
    const byId = new Map(map.papers.map((p) => [p.paper_id, p]));
    setMap({
      ...map,
      topic: change.topic ?? map.topic,
      papers: change.paper_ids ? change.paper_ids.map((id) => byId.get(id)!).filter(Boolean) : map.papers,
    });
    try {
      setMap(await client.updateReadingMap(map.id, change));
      setError(null);
      onChanged();
    } catch (caught) {
      setMap(before);
      setError((caught as Error).message);
    }
  }

  const ids = map.papers.map((p) => p.paper_id);
  const move = (index: number, by: -1 | 1) => {
    const order = ids.slice();
    [order[index], order[index + by]] = [order[index + by], order[index]];
    void update({ paper_ids: order });
  };

  return (
    <WithListChat
      open={asking}
      chat={
        <ListChat
          path={`reading-maps/${map.id}`}
          open={asking}
          papers={chatPapers}
          intro="Ask for guidance on this map. Answers link to the papers they mention."
          sees="Knows the abstracts and notes, and searches for more when needed."
          starters={MAP_STARTERS}
          folderId={map.folder_id}
          onShowPaper={showPaper}
          onAdded={onChanged}
          onChanged={() => {
            void load();
            onChanged();
          }}
          onClose={() => setAsking(false)}
        />
      }
    >
    <div className="mapsPage">
      <header className="pageHeader">
        <button className="iconButton" onClick={onBack} aria-label="Back to reading maps" title="Back to reading maps">
          <ArrowLeft />
        </button>
        <span className="crumb">Reading map</span>
        <span className="headerSpacer" />
        <ConfirmButton
          label="Delete"
          question="Delete this map? Its papers stay in your library."
          onConfirm={() =>
            void client.deleteReadingMap(map.id).then(onDeleted, (caught: Error) => setError(caught.message))
          }
        />
        {onShare && map.papers.length > 0 && (
          <button className="button" onClick={() => onShare(map)}>
            <PeopleIcon /> Share with team
          </button>
        )}
        <AskButton open={asking} onToggle={() => setAsking(!asking)} />
        {next && (
          <button className="button primary" onClick={() => router.push(`/papers/${next.paper_id}`)}>
            {readLabel(map)} <ArrowRight />
          </button>
        )}
      </header>
      <div className="mapsBody">
        <div className="docHead">
          <div className="docTitle">
            {renaming ? (
              <InlineInput
                label="Map name"
                initial={map.topic}
                onSubmit={(topic) => {
                  setRenaming(false);
                  if (topic !== map.topic) void update({ topic });
                }}
                onCancel={() => setRenaming(false)}
              />
            ) : (
              <>
                <h1 id="library-heading">{map.topic}</h1>
                <button className="iconButton small" onClick={() => setRenaming(true)} aria-label="Rename map" title="Rename map">
                  <Pencil />
                </button>
              </>
            )}
          </div>
          {map.papers.length > 0 && (
            <div className="mapSummary">
              <span>
                {read === map.papers.length ? `All ${read} papers read` : `${read} of ${map.papers.length} papers read`}
              </span>
              <Progress done={read} total={map.papers.length} />
            </div>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {map.papers.length === 0 ? (
          <p className="emptyState small">Every paper in this map has been deleted from your library.</p>
        ) : (
          <ol className="mapPath" ref={list}>
            {map.papers.map((paper, index) => (
              <li
                key={paper.paper_id}
                data-paper={paper.paper_id}
                className={`${pointed === paper.paper_id ? "current" : ""} ${next?.paper_id === paper.paper_id ? "upNext" : ""} ${paper.reading_status === "read" ? "read" : ""}`}
              >
                <span className="mapStep" aria-hidden>
                  {paper.reading_status === "read" ? <Check /> : index + 1}
                </span>
                <div className="mapPaper">
                  <RecordTitle title={paper.title} paperId={paper.paper_id} />
                  <Byline authors={paper.authors} year={paper.year} venue={paper.venue}>
                    {paper.page_count > 0 && (
                      <span>
                        {paper.reading_status === "in_progress" && paper.last_page
                          ? `Page ${paper.last_page} of ${paper.page_count}`
                          : `${paper.page_count} ${paper.page_count === 1 ? "page" : "pages"}`}
                      </span>
                    )}
                  </Byline>
                  {paper.reason && (
                    <span className="recordReason">
                      <MathText text={paper.reason} />
                    </span>
                  )}
                </div>
                <div className="mapControls">
                  <label className={`statusSelect status-${paper.reading_status}`}>
                  <span className="visuallyHidden">Status of {paper.title}</span>
                  <span className="statusDot" aria-hidden />
                  <select
                    value={paper.reading_status}
                    onChange={(event) => void setStatus(paper.paper_id, event.target.value as ReadingStatus)}
                  >
                    {(Object.keys(READING_STATUS) as ReadingStatus[]).map((status) => (
                      <option key={status} value={status}>
                        {READING_STATUS[status]}
                      </option>
                    ))}
                  </select>
                </label>
                  <span className="mapEdit">
                    <button
                      className="iconButton"
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                      aria-label={`Move ${paper.title} earlier`}
                      title="Read earlier"
                    >
                      <ChevronUp />
                    </button>
                    <button
                      className="iconButton"
                      disabled={index === map.papers.length - 1}
                      onClick={() => move(index, 1)}
                      aria-label={`Move ${paper.title} later`}
                      title="Read later"
                    >
                      <ChevronDown />
                    </button>
                    {map.papers.length > 1 && (
                      <button
                        className="iconButton"
                        onClick={() => void update({ paper_ids: ids.filter((id) => id !== paper.paper_id) })}
                        aria-label={`Remove ${paper.title} from this map`}
                        title="Remove from map (stays in your library)"
                      >
                        <Close />
                      </button>
                    )}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        )}
        <p className="hint mapFoot">Opening a paper marks it in progress. Mark it read when you&apos;re done, here or from the paper.</p>
      </div>
    </div>
    </WithListChat>
  );
}
