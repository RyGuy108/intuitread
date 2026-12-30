"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  client,
  READING_STATUS,
  teamReviewExportUrl,
  type ReadingStatus,
  type ReviewDecision,
  type SharedLists,
  type TeamFolder,
  type TeamMap,
  type TeamMapPaper,
  type TeamReview,
  type TeamReviewPaper,
} from "@/lib/api";
import { useAccount } from "@/lib/account";
import { grouped, matching } from "@/lib/review";
import { callsInWords, inTeamBand, progressOf, teamBandCounts, toFetch, type TeamBand } from "@/lib/team-review";
import { useOnReturn } from "@/lib/use-on-return";

import { Dialog } from "./dialog";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Download, PeopleIcon, Plus, Search } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { PaperRow, published, SearchFlow, SearchRecord, toggled, useScreeningKeys } from "./literature-review";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { Byline } from "./paper-record";
import { Progress } from "./reading-maps";
import { FormFoot, useSubmit } from "./sign-in";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
/** How often to look for what teammates did, in milliseconds. */
const REFRESH = 30_000;

/** Loads now, every half minute, and when the reader comes back to the page. */
function useRefreshed(load: () => Promise<void>) {
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH);
    return () => clearInterval(timer);
  }, [load]);
  useOnReturn(() => void load());
}

/** The reviews and reading maps of a team folder. */
export function TeamListsTables({ folder, onOpen }: { folder: TeamFolder; onOpen: (list: "review" | "map", id: string) => void }) {
  const [lists, setLists] = useState<SharedLists | null>(null);
  const [error, setError] = useState<string | null>(null);
  useRefreshed(useCallback(() => client.sharedLists(folder.id).then(setLists, (caught: Error) => setError(caught.message)), [folder.id]));

  if (!lists)
    return (
      <p className="emptyState small" role={error ? "alert" : "status"}>
        {error ?? "Loading…"}
      </p>
    );
  if (!lists.reviews.length && !lists.maps.length)
    return (
      <div className="emptyState">
        <h2>No reviews or maps yet</h2>
        <p>
          {folder.can_edit
            ? "Open one of your literature reviews or reading maps and choose Share with team."
            : "They appear here when someone who can change this folder shares one."}
        </p>
      </div>
    );
  const row = (list: "review" | "map", id: string, title: string, cells: React.ReactNode) => (
    <tr key={id} onClick={() => onOpen(list, id)}>
      <td>
        {/* Its click opens the list from the row. */}
        <button className="savedTitle">{title}</button>
      </td>
      {cells}
    </tr>
  );
  return (
    <div className="teamLists">
      {lists.reviews.length > 0 && (
        <section>
          <h2 className="sectionLabel">Literature reviews</h2>
          <table className="savedTable">
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col" className="num">Papers</th>
                <th scope="col" className="num">Kept</th>
                <th scope="col" className="num">Left for you</th>
                <th scope="col">Shared by</th>
                <th scope="col" className="date">Shared</th>
              </tr>
            </thead>
            <tbody>
              {lists.reviews.map((review) =>
                row(
                  "review",
                  review.id,
                  review.question,
                  <>
                    <td className="num">{review.papers}</td>
                    <td className="num">{review.kept}</td>
                    <td className="num">{review.left_for_me || "–"}</td>
                    <td className="sharer">{review.shared_by_name}</td>
                    <td className="date">{DATE.format(new Date(review.created_at))}</td>
                  </>,
                ),
              )}
            </tbody>
          </table>
        </section>
      )}
      {lists.maps.length > 0 && (
        <section>
          <h2 className="sectionLabel">Reading maps</h2>
          <table className="savedTable">
            <thead>
              <tr>
                <th scope="col">Topic</th>
                <th scope="col" className="progressCol">Read by you</th>
                <th scope="col">Shared by</th>
                <th scope="col" className="date">Shared</th>
              </tr>
            </thead>
            <tbody>
              {lists.maps.map((map) =>
                row(
                  "map",
                  map.id,
                  map.topic,
                  <>
                    <td className="progressCol">
                      <span>
                        {map.read} of {map.papers}
                      </span>
                      <Progress done={map.read} total={map.papers} />
                    </td>
                    <td className="sharer">{map.shared_by_name}</td>
                    <td className="date">{DATE.format(new Date(map.created_at))}</td>
                  </>,
                ),
              )}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function NotThere({ what, error }: { what: string; error: string | null }) {
  return (
    <p className="emptyState small" role={error ? "alert" : "status"}>
      {error ? `This ${what} is not there, or you are no longer in its team.` : "Loading…"}
    </p>
  );
}

function BackToFolder({ name, onBack }: { name: string; onBack: () => void }) {
  return (
    <>
      <button className="iconButton" onClick={onBack} aria-label={`Back to ${name}`} title={`Back to ${name}`}>
        <ArrowLeft />
      </button>
      <span className="crumb">{name}</span>
    </>
  );
}

const EMPTY: Record<TeamBand, string> = {
  mine: "You have been through all your papers.",
  relevant: "No paper answered the question directly. Look under Related.",
  related: "No papers here.",
  out: "No papers here.",
  kept: "Nothing kept yet. A paper is listed here when someone keeps it and nobody skips it.",
  split: "Nobody disagrees.",
};

/** A literature review that a team screens together: everyone's own calls, side by side. */
export function TeamReviewDetail({
  reviewId,
  onFolder,
  onLibraryChanged,
}: {
  reviewId: string;
  onFolder: (id: string) => void;
  onLibraryChanged: () => void;
}) {
  const router = useRouter();
  const me = useAccount()?.user?.id ?? "";
  const [review, setReview] = useState<TeamReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<TeamBand | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const [adding, setAdding] = useState<Record<string, "adding" | string>>({});
  const [bulk, setBulk] = useState<string | null>(null);
  const [splitting, setSplitting] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  // Calls on their way: a refresh that was asked for before one landed would undo it on screen.
  const sent = useRef(0);

  useRefreshed(
    useCallback(() => {
      const before = sent.current;
      return client.teamReview(reviewId).then(
        (fresh) => {
          if (sent.current === before) setReview(fresh);
        },
        (caught: Error) => setError(caught.message),
      );
    }, [reviewId]),
  );

  const papers = useMemo(() => review?.papers ?? [], [review]);
  const counts = useMemo(() => teamBandCounts(papers, me), [papers, me]);
  const isSplit = papers.some((paper) => paper.assigned.length);
  const handed = papers.some((paper) => paper.assigned.includes(me));
  // Someone with papers to screen starts with those.
  const [start, setStart] = useState<TeamBand | null>(null);
  if (review && !start) setStart(counts.mine ? "mine" : "relevant");
  const band = picked ?? start ?? "relevant";
  const groups = useMemo(() => {
    const shown = matching(papers.filter((paper) => inTeamBand(paper, band, me)), query) as TeamReviewPaper[];
    return grouped(shown, "relevance", []) as Array<{ name: string; summary: string; papers: TeamReviewPaper[] }>;
  }, [papers, band, me, query]);
  const order = useMemo(() => groups.flatMap((group) => group.papers.map((paper) => paper.id)), [groups]);
  const names = useMemo(() => new Map(review?.screeners.map((person) => [person.user_id, person.name])), [review]);

  const patch = (id: string, change: Partial<TeamReviewPaper>) =>
    setReview((now) => now && { ...now, papers: now.papers.map((paper) => (paper.id === id ? { ...paper, ...change } : paper)) });

  async function decide(paper: TeamReviewPaper, decision: ReviewDecision) {
    const next = paper.decision === decision ? null : decision;
    sent.current += 1;
    patch(paper.id, { decision: next });
    try {
      patch(paper.id, await client.callTeamPaper(reviewId, paper.id, next));
      setError(null);
    } catch (caught) {
      patch(paper.id, { decision: paper.decision });
      setError((caught as Error).message);
    } finally {
      sent.current += 1;
    }
  }

  useScreeningKeys({
    enabled: !!review && !splitting,
    order,
    current,
    list,
    stays: band !== "kept" && band !== "split",
    onMove: setCurrent,
    onToggle: (id) => setOpen((ids) => toggled(ids, id)),
    onDecide: review?.can_edit
      ? (id, decision) => {
          const paper = papers.find((p) => p.id === id);
          if (paper) void decide(paper, decision);
        }
      : undefined,
  });

  if (!review) return <NotThere what="review" error={error} />;

  /** Into the team folder, by way of one's own library, where the PDF is fetched to. */
  async function add(paper: TeamReviewPaper): Promise<boolean> {
    if (!review) return false;
    setAdding((now) => ({ ...now, [paper.id]: "adding" }));
    try {
      const own = paper.library_paper_id ?? (await client.importLink(paper.link!, null)).id;
      const [shared] = await client.addTeamPapers(review.folder_id, [own], false);
      sent.current += 1;
      patch(paper.id, { library_paper_id: own, team_paper_id: shared.id });
      setAdding((now) => Object.fromEntries(Object.entries(now).filter(([id]) => id !== paper.id)));
      onLibraryChanged();
      return true;
    } catch (caught) {
      setAdding((now) => ({ ...now, [paper.id]: (caught as Error).message }));
      return false;
    }
  }

  const wanted = toFetch(papers);
  async function addKept() {
    let done = 0;
    // One at a time: each add downloads a PDF, and arXiv asks for gentle traffic.
    for (const [index, paper] of wanted.entries()) {
      setBulk(`Adding ${index + 1} of ${wanted.length}…`);
      if (await add(paper)) done += 1;
    }
    setBulk(done === wanted.length ? null : `Added ${done} of ${wanted.length}. The others show why they failed.`);
  }

  const openPaper = (paper: TeamReviewPaper) => {
    setError(null);
    setBulk("Opening…"); // the first time, it may have to come from arXiv
    return client.openTeamPaper(paper.team_paper_id!).then(
      ({ paper_id }) => router.push(`/papers/${paper_id}?${new URLSearchParams({ back: `team-review=${review.id}` })}`),
      (caught: Error) => {
        setBulk(null);
        setError(caught.message);
      },
    );
  };
  const download = (kind: "bib" | "ris" | "csv", which: "kept" | "all") => {
    window.location.href = teamReviewExportUrl(review.id, kind, which);
  };
  const kept = counts.kept ? undefined : "Nothing is kept yet";
  const tabs: Array<[TeamBand, string]> = [
    ...(handed ? [["mine", "Yours to screen"] as [TeamBand, string]] : []),
    ["relevant", "Relevant"],
    ["related", "Related"],
    ["out", "Screened out"],
    ["kept", "Kept"],
    ["split", "Disagreements"],
  ];

  return (
    <div className="mapsPage">
      <header className="pageHeader reviewHeader">
        <BackToFolder name={review.folder_name} onBack={() => onFolder(review.folder_id)} />
        <span className="headerSpacer" />
        {review.can_delete && (
          <ConfirmButton
            label="Remove"
            question={`Remove this review and everyone's calls for all of ${review.team_name}?`}
            confirmLabel="Remove"
            onConfirm={() => void client.deleteTeamReview(review.id).then(() => onFolder(review.folder_id), (caught: Error) => setError(caught.message))}
          />
        )}
        <Menu
          label="Export"
          buttonClassName="button"
          align="end"
          button={
            <>
              <Download /> Export <ChevronDown />
            </>
          }
          items={[
            { label: "BibTeX", hint: kept ?? "What the team keeps", disabled: !!kept, onSelect: () => download("bib", "kept") },
            { label: "RIS", hint: kept ?? "For Zotero, EndNote or Mendeley", disabled: !!kept, onSelect: () => download("ris", "kept") },
            "divider",
            { label: "Screening log (CSV)", hint: `All ${papers.length} papers, with who kept or skipped each`, onSelect: () => download("csv", "all") },
          ]}
        />
        {review.can_edit && wanted.length > 0 && (
          <button className="button primary" disabled={!!bulk?.startsWith("Adding")} onClick={() => void addKept()}>
            <Plus /> Add {wanted.length} kept to {review.folder_name}
          </button>
        )}
      </header>

      <div className="mapsBody">
        <div className="docHead">
          <h1 id="library-heading">{review.question}</h1>
          <p>
            Shared with {review.team_name} by {review.shared_by_name}. Searched on {DATE.format(new Date(review.created_at))}. {published(review)}
          </p>
        </div>
        <SearchFlow stats={review.stats} read={papers.length} relevant={counts.relevant} related={counts.related} />
        <div className="reviewColumns">
          <div className="reviewMain">
            <div className="reviewToolbar">
              <div className="bandTabs" role="tablist" aria-label="Which papers to show">
                {tabs.map(([key, label]) => (
                  <button
                    key={key}
                    role="tab"
                    aria-selected={band === key}
                    className={band === key ? "active" : ""}
                    onClick={() => {
                      setPicked(key);
                      setCurrent(null);
                    }}
                  >
                    {label} <span className="count">{counts[key]}</span>
                  </button>
                ))}
              </div>
              <label className="searchField reviewFilter">
                <Search />
                <span className="visuallyHidden">Filter these papers</span>
                <input type="search" placeholder="Filter" value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
            </div>
            {bulk && (
              <p className="hint" role="status">
                {bulk}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {band === "mine" && groups.length > 0 && <p className="hint">What others say about these papers is shown once you decide.</p>}
            <div ref={list}>
              {!groups.length && <p className="emptyState small">{query ? `No papers here match “${query}”.` : EMPTY[band]}</p>}
              {groups.map((group) => (
                <section key={group.name || "all"} className="reviewGroup" aria-label={group.name || "Papers"}>
                  {group.name && (
                    <header>
                      <h2>
                        {group.name} <span className="count">{group.papers.length}</span>
                      </h2>
                      <p>{group.summary}</p>
                    </header>
                  )}
                  <ol className="reviewList">
                    {group.papers.map((paper) => {
                      const words = callsInWords(paper, names, me);
                      const state = adding[paper.id];
                      return (
                        <PaperRow
                          key={paper.id}
                          paper={paper}
                          current={current === paper.id}
                          open={open.has(paper.id)}
                          adding={state && state !== "adding" ? { kind: "failed", message: state } : undefined}
                          showTheme
                          showFirst={false}
                          onFocus={() => setCurrent(paper.id)}
                          onToggle={() => setOpen((ids) => toggled(ids, paper.id))}
                          onDecide={review.can_edit ? (decision) => void decide(paper, decision) : undefined}
                          onAdd={() => undefined}
                          said={words && <p className={`teamCalls ${paper.verdict === "split" ? "split" : ""}`}>{words}</p>}
                          add={
                            paper.team_paper_id ? (
                              <button className="textButton" onClick={() => void openPaper(paper)}>
                                Open in folder
                              </button>
                            ) : state === "adding" ? (
                              <span className="hint">
                                <span className="spinner" aria-hidden /> Adding
                              </span>
                            ) : !review.can_edit ? null : paper.link || paper.library_paper_id ? (
                              <button className="textButton" onClick={() => void add(paper)}>
                                Add to folder
                              </button>
                            ) : (
                              <span className="hint" title="No open PDF could be found. Open the record to get it from the publisher, upload it, then share it with the team.">
                                No open PDF
                              </span>
                            )
                          }
                        />
                      );
                    })}
                  </ol>
                </section>
              ))}
            </div>
            {order.length > 0 && (
              <p className="hint reviewKeys">
                Keyboard: <kbd>J</kbd> <kbd>K</kbd> move, {review.can_edit && <><kbd>Y</kbd> keep, <kbd>N</kbd> skip, </>}
                <kbd>A</kbd> abstract.
              </p>
            )}
          </div>
          <aside className="rail reviewRail" aria-label="About this screening">
            <section>
              <h2>Screening</h2>
              {isSplit ? (
                <ul className="screeners">
                  {review.screeners
                    .map((person) => ({ ...person, ...progressOf(papers, person.user_id) }))
                    .filter((person) => person.total)
                    .map((person) => (
                      <li key={person.user_id}>
                        <span>{person.user_id === me ? "You" : person.name}</span>
                        <span>
                          {person.done} of {person.total}
                        </span>
                        <Progress done={person.done} total={person.total} />
                      </li>
                    ))}
                </ul>
              ) : (
                <p>Everyone goes through the same list. Split it to give each person papers of their own.</p>
              )}
              {review.can_edit && (
                <button className="button" onClick={() => setSplitting(true)}>
                  <PeopleIcon /> {isSplit ? "Change the split" : "Split the screening"}
                </button>
              )}
            </section>
            <section>
              <h2>Rated against</h2>
              {review.criteria.length ? (
                <ul className="criteriaList">
                  {review.criteria.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              ) : (
                <p>The question itself.</p>
              )}
              <p>Ratings come from titles and abstracts only. Use them as a first screen.</p>
            </section>
          </aside>
        </div>
        {review.queries.length > 0 && <SearchRecord review={review} />}
      </div>
      {splitting && (
        <SplitDialog
          review={review}
          onClose={() => setSplitting(false)}
          onSplit={(fresh) => {
            sent.current += 1;
            setReview(fresh);
            setPicked(null);
            setStart(null);
            setSplitting(false);
          }}
        />
      )}
    </div>
  );
}

function SplitDialog({ review, onClose, onSplit }: { review: TeamReview; onClose: () => void; onSplit: (review: TeamReview) => void }) {
  const assigned = review.papers.flatMap((paper) => (paper.assigned.length ? [paper.assigned.length] : []));
  const before = review.screeners.filter((person) => person.total).map((person) => person.user_id);
  const [people, setPeople] = useState(new Set(before.length ? before : review.screeners.map((person) => person.user_id)));
  const [readers, setReaders] = useState<1 | 2>(Math.max(0, ...assigned) > 1 ? 2 : 1);
  const papers = review.relevant + review.related;
  const both = readers === 2 && people.size < 2;
  const { saving, error, submit } = useSubmit(async () => onSplit(await client.splitTeamReview(review.id, [...people], readers)));
  const each = people.size ? Math.ceil((papers * readers) / people.size) : 0;
  return (
    <Dialog title="Split the screening" className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        The {papers} relevant and related papers are dealt out evenly. Papers someone has decided on stay with them, and nobody loses a
        call they made.
      </p>
      <form className="detailsForm" onSubmit={submit}>
        <fieldset className="wide splitPeople">
          <legend>Who screens</legend>
          {review.screeners.map((person) => (
            <label key={person.user_id} className="checkLine">
              <input type="checkbox" checked={people.has(person.user_id)} onChange={() => setPeople((now) => toggled(now, person.user_id))} />
              <span>{person.name}</span>
            </label>
          ))}
        </fieldset>
        <label className="wide">
          Each paper is screened by
          <select value={readers} onChange={(event) => setReaders(Number(event.target.value) as 1 | 2)}>
            <option value={1}>One person</option>
            <option value={2}>Two people, to compare</option>
          </select>
          <small>{both ? "Choose at least two people for this." : people.size > 0 && `About ${each} ${each === 1 ? "paper" : "papers"} each.`}</small>
        </label>
        <FormFoot error={error}>
          {before.length > 0 && (
            <button
              type="button"
              className="textButton"
              disabled={saving}
              onClick={() => void client.splitTeamReview(review.id, [], 1).then(onSplit, () => undefined)}
            >
              Stop splitting
            </button>
          )}
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={saving || !people.size || both}>
            Split
          </button>
        </FormFoot>
      </form>
    </Dialog>
  );
}

/** A reading map of a team, followed in one's own copies of the papers. */
export function TeamMapDetail({ mapId, onFolder, onChanged }: { mapId: string; onFolder: (id: string) => void; onChanged: () => void }) {
  const router = useRouter();
  const [map, setMap] = useState<TeamMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const load = useCallback(() => client.teamMap(mapId).then(setMap, (caught: Error) => setError(caught.message)), [mapId]);
  useRefreshed(load);
  if (!map) return <NotThere what="reading map" error={error} />;

  const read = map.papers.filter((paper) => paper.reading_status === "read").length;
  const next = map.papers.find((paper) => paper.reading_status === "in_progress") ?? map.papers.find((paper) => paper.reading_status !== "read");

  async function open(paper: TeamMapPaper) {
    setOpening(paper.id);
    setError(null);
    try {
      const { paper_id } = await client.openTeamPaper(paper.id);
      router.push(`/papers/${paper_id}?${new URLSearchParams({ back: `team-map=${mapId}` })}`);
    } catch (caught) {
      setError((caught as Error).message);
      setOpening(null);
    }
  }

  async function setStatus(paper: TeamMapPaper, status: ReadingStatus) {
    setMap((now) => now && { ...now, papers: now.papers.map((p) => (p.id === paper.id ? { ...p, reading_status: status } : p)) });
    try {
      await client.updatePaper(paper.paper_id!, { reading_status: status });
      onChanged();
    } catch (caught) {
      setError((caught as Error).message);
      void load();
    }
  }

  return (
    <div className="mapsPage">
      <header className="pageHeader">
        <BackToFolder name={map.folder_name} onBack={() => onFolder(map.folder_id)} />
        <span className="headerSpacer" />
        {map.can_delete && (
          <ConfirmButton
            label="Remove"
            question={`Remove this map for all of ${map.team_name}? Its papers stay in the folder.`}
            confirmLabel="Remove"
            onConfirm={() => void client.deleteTeamMap(map.id).then(() => onFolder(map.folder_id), (caught: Error) => setError(caught.message))}
          />
        )}
        {next && (
          <button className="button primary" disabled={!!opening} onClick={() => void open(next)}>
            {read || next.reading_status === "in_progress" ? "Continue reading" : "Start reading"} <ArrowRight />
          </button>
        )}
      </header>
      <div className="mapsBody">
        <div className="docHead">
          <h1 id="library-heading">{map.topic}</h1>
          <p>
            Shared with {map.team_name} by {map.shared_by_name}. Your progress is only shown to you.
          </p>
          {map.papers.length > 0 && (
            <div className="mapSummary">
              <span>{read === map.papers.length ? `You have read all ${read} papers` : `You have read ${read} of ${map.papers.length} papers`}</span>
              <Progress done={read} total={map.papers.length} />
            </div>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!map.papers.length && <p className="emptyState small">Every paper of this map has been taken out of the folder.</p>}
        <ol className="mapPath">
          {map.papers.map((paper, index) => (
            <li key={paper.id} className={`${next?.id === paper.id ? "upNext" : ""} ${paper.reading_status === "read" ? "read" : ""}`}>
              <span className="mapStep" aria-hidden>
                {paper.reading_status === "read" ? <Check /> : index + 1}
              </span>
              <div className="mapPaper">
                <span className="recordTitle">
                  <button className="recordOpen" disabled={!!opening} onClick={() => void open(paper)}>
                    <MathText text={paper.title} />
                  </button>
                </span>
                <Byline authors={paper.authors} year={paper.year} venue={paper.venue}>
                  {paper.page_count > 0 && <span>{paper.page_count === 1 ? "1 page" : `${paper.page_count} pages`}</span>}
                </Byline>
                {paper.reason && (
                  <span className="recordReason">
                    <MathText text={paper.reason} />
                  </span>
                )}
                {!paper.has_pdf && !paper.paper_id && <span className="hint">The PDF is not shared. Add your own copy to read it here.</span>}
              </div>
              <div className="mapControls">
                {opening === paper.id ? (
                  <span className="hint">Opening…</span>
                ) : (
                  paper.paper_id && (
                    <label className={`statusSelect status-${paper.reading_status}`}>
                      <span className="visuallyHidden">Status of {paper.title}</span>
                      <span className="statusDot" aria-hidden />
                      <select value={paper.reading_status ?? "not_started"} onChange={(event) => void setStatus(paper, event.target.value as ReadingStatus)}>
                        {(Object.keys(READING_STATUS) as ReadingStatus[]).map((status) => (
                          <option key={status} value={status}>
                            {READING_STATUS[status]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )
                )}
              </div>
            </li>
          ))}
        </ol>
        {map.papers.length > 0 && <p className="hint mapFoot">Opening a paper adds a copy to your library, with notes and progress of your own.</p>}
      </div>
    </div>
  );
}
