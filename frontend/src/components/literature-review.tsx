"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  client,
  reviewExportUrl,
  type Review,
  type ReviewDecision,
  type ReviewDepth,
  type ReviewPaper,
  type ReviewRequest,
  type ReviewSummary,
} from "@/lib/api";
import { authorLine } from "@/lib/format";
import {
  bandCounts,
  bandOf,
  grouped,
  inBand,
  lines,
  matching,
  parseYear,
  yearRange,
  type Band,
  type Grouping,
} from "@/lib/review";
import { ArrowLeft, Check, ChevronDown, Close, Download, Plus, Search } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { SOURCE_NAMES } from "./reading-maps";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const NUMBER = new Intl.NumberFormat();

const DEPTHS: Record<ReviewDepth, { label: string; hint: string }> = {
  quick: { label: "Quick", hint: "reads about 90 abstracts, a minute or two" },
  thorough: { label: "Thorough", hint: "reads about 180 abstracts, a few minutes" },
};

const STAGES: Array<{ key: string; label: string }> = [
  { key: "planning", label: "Wording the searches" },
  { key: "searching", label: "Searching OpenAlex, Semantic Scholar and arXiv" },
  { key: "screening", label: "Reading abstracts and rating each paper" },
  { key: "citations", label: "Following citations from the best matches" },
  { key: "themes", label: "Grouping the relevant papers into themes" },
];

/** "Semantic Scholar did not answer.": a service that never answered, apart from one that missed some. */
function unanswered(stats: Review["stats"]): string {
  const failed = stats.failed ?? [];
  const names = (services: string[]) => listNames(services.map((s) => SOURCE_NAMES[s] ?? s));
  const silent = failed.filter((s) => stats.sources?.[s] === undefined);
  const partly = failed.filter((s) => stats.sources?.[s] !== undefined);
  return [
    silent.length ? `${names(silent)} did not answer any of the searches.` : "",
    partly.length ? `${names(partly)} answered only some of the searches.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const listNames = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const plural = (count: number, word: string) => `${NUMBER.format(count)} ${word}${count === 1 ? "" : "s"}`;

/** Literature review: start a search of the literature, or open a saved one. */
export function ReviewsHome({
  prefill,
  onOpen,
}: {
  /** An earlier review's search, to change and run again. */
  prefill?: ReviewRequest | null;
  onOpen: (id: string) => void;
}) {
  const [reviews, setReviews] = useState<ReviewSummary[] | null>(null);
  const [question, setQuestion] = useState(prefill?.question ?? "");
  const [from, setFrom] = useState(prefill?.year_from ? String(prefill.year_from) : "");
  const [to, setTo] = useState(prefill?.year_to ? String(prefill.year_to) : "");
  const [depth, setDepth] = useState<ReviewDepth>(prefill?.depth ?? "quick");
  const [own, setOwn] = useState(!!prefill);
  const [queries, setQueries] = useState(prefill?.queries.join("\n") ?? "");
  const [criteria, setCriteria] = useState(prefill?.criteria.join("\n") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    client.aiStatus().then((status) => setDemo(status.provider === "demo"), () => undefined);
    client.reviews().then(setReviews, (caught: Error) => setError(caught.message));
  }, []);

  const badYear = (from.trim() !== "" && parseYear(from) === null) || (to.trim() !== "" && parseYear(to) === null);
  const backwards = !badYear && !!parseYear(from) && !!parseYear(to) && parseYear(from)! > parseYear(to)!;
  const ready = question.trim().length >= 8 && !badYear && !backwards;

  async function start() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const review = await client.startReview({
        question: question.trim(),
        year_from: parseYear(from),
        year_to: parseYear(to),
        depth,
        queries: own ? lines(queries).slice(0, 8) : [],
        criteria: own ? lines(criteria).slice(0, 6) : [],
      });
      onOpen(review.id);
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mapsPage">
      <header className="pageHeader">
        <h1 id="library-heading">Literature review</h1>
      </header>
      <div className="mapsBody reviewBody">
        <form
          className="mapCreate reviewForm"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <h2>New search</h2>
          <p className="hint">
            State the question as you would to a colleague. IntuitRead words it as several database searches, runs them
            in OpenAlex, Semantic Scholar and arXiv, follows citations from the best matches, and rates every paper
            against your question from its abstract. Every result is a real record, and the searches are saved so you
            can check them and run them again.
          </p>
          {demo && (
            <p className="reviewNote">
              Demo mode: no Claude API key is set. The searches are real, but they use your question&apos;s own words and
              the ratings only count shared words. Add ANTHROPIC_API_KEY to .env for real screening.
            </p>
          )}
          <label className="reviewField">
            <span>Research question</span>
            <textarea
              autoFocus
              rows={2}
              value={question}
              maxLength={1000}
              placeholder="For example: How can hallucinations in language model output be detected without access to the model's internals?"
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void start();
              }}
            />
          </label>
          <div className="reviewOptions">
            <label className="reviewField yearField">
              <span>From year</span>
              <input inputMode="numeric" value={from} placeholder="Any" maxLength={4} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="reviewField yearField">
              <span>To year</span>
              <input inputMode="numeric" value={to} placeholder="Any" maxLength={4} onChange={(e) => setTo(e.target.value)} />
            </label>
            <fieldset className="reviewField depthField">
              <legend>Depth</legend>
              {(Object.keys(DEPTHS) as ReviewDepth[]).map((key) => (
                <label key={key} className="radioLine">
                  <input type="radio" name="review-depth" checked={depth === key} onChange={() => setDepth(key)} />
                  <span>
                    {DEPTHS[key].label} <span className="hint">{DEPTHS[key].hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </div>
          <label className="checkLine reviewOwn">
            <input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} />
            Write the searches and inclusion criteria myself
          </label>
          {own && (
            <div className="reviewAdvanced">
              <label className="reviewField">
                <span>Searches, one per line (up to 8)</span>
                <textarea
                  rows={4}
                  value={queries}
                  placeholder={"hallucination detection language models\nblack-box factuality self-consistency"}
                  onChange={(event) => setQueries(event.target.value)}
                />
                <span className="hint">
                  Two to five keywords each. A paper must have every word of a search in its title or abstract. Leave
                  empty to have them written for you.
                </span>
              </label>
              <label className="reviewField">
                <span>Inclusion criteria, one per line (up to 6)</span>
                <textarea
                  rows={4}
                  value={criteria}
                  placeholder={"Proposes or evaluates a detection method\nNeeds no access to model weights or logits"}
                  onChange={(event) => setCriteria(event.target.value)}
                />
                <span className="hint">What a paper must be about to count as relevant. Leave empty to have them written for you.</span>
              </label>
            </div>
          )}
          <div className="reviewSubmit">
            <button className="button primary" type="submit" disabled={busy || !ready}>
              <Search /> {busy ? "Starting…" : "Search the literature"}
            </button>
            {badYear && <span className="error">Years need four digits, such as 2019.</span>}
            {backwards && <span className="error">The first year is after the last.</span>}
            {error && (
              <span className="error" role="alert">
                {error}
              </span>
            )}
          </div>
        </form>

        <section className="mapList" aria-label="Saved searches">
          <h2 className="sectionLabel">Saved searches</h2>
          {reviews === null ? (
            !error && <p className="hint">Loading…</p>
          ) : reviews.length === 0 ? (
            <p className="hint">None yet. Each search is kept with its results, your keep and skip calls, and how it was run.</p>
          ) : (
            <ul>
              {reviews.map((review) => (
                <li key={review.id}>
                  <button className="reviewListRow" onClick={() => onOpen(review.id)}>
                    <span className="mapListTitle">{review.question}</span>
                    <span className="mapListMeta">
                      {review.status === "running"
                        ? "Searching…"
                        : review.status === "failed"
                          ? "Did not finish"
                          : `${review.relevant} relevant · ${review.related} related${review.kept ? ` · ${review.kept} kept` : ""}`}
                    </span>
                    <span className="mapListMeta">{DATE_FORMAT.format(new Date(review.created_at))}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

type AddState = { kind: "adding" } | { kind: "failed"; message: string };

/** One literature review: its progress while it runs, then the rated papers to go through. */
export function ReviewDetail({
  reviewId,
  onBack,
  onRunAgain,
  onDeleted,
  onLibraryChanged,
}: {
  reviewId: string;
  onBack: () => void;
  onRunAgain: (request: ReviewRequest) => void;
  onDeleted: () => void;
  onLibraryChanged: () => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [band, setBand] = useState<Band>("relevant");
  const [grouping, setGrouping] = useState<Grouping>("relevance");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const [adding, setAdding] = useState<Record<string, AddState>>({});
  const [bulk, setBulk] = useState<string | null>(null);
  const folder = useRef<string | null>(null);
  // True while the folder was made here and nothing has landed in it yet.
  const madeFolder = useRef(false);
  const list = useRef<HTMLDivElement>(null);

  const load = useCallback(
    () => client.review(reviewId).then(setReview, (caught: Error) => setError(caught.message)),
    [reviewId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // While the search runs, ask how far it has got.
  const running = review?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [running, load]);

  const papers = useMemo(() => review?.papers ?? [], [review]);
  const counts = useMemo(() => bandCounts(papers), [papers]);
  const shown = useMemo(() => matching(papers.filter((p) => inBand(p, band)), query), [papers, band, query]);
  const groups = useMemo(() => grouped(shown, grouping, review?.themes ?? []), [shown, grouping, review]);
  const order = useMemo(() => groups.flatMap((group) => group.papers.map((p) => p.id)), [groups]);

  const patch = useCallback((id: string, change: Partial<ReviewPaper>) => {
    setReview((now) => now && { ...now, papers: now.papers.map((p) => (p.id === id ? { ...p, ...change } : p)) });
  }, []);

  const decide = useCallback(
    async (paper: ReviewPaper, decision: ReviewDecision) => {
      const next = paper.decision === decision ? null : decision;
      patch(paper.id, { decision: next });
      try {
        await client.decideReviewPaper(reviewId, paper.id, next);
        setError(null);
      } catch (caught) {
        patch(paper.id, { decision: paper.decision });
        setError((caught as Error).message);
      }
    },
    [patch, reviewId],
  );

  /** The folder this review's papers go into: one named after the question, made when first needed. */
  async function reviewFolder(question: string): Promise<string> {
    if (folder.current) return folder.current;
    const name = question.slice(0, 120).trim();
    const existing = (await client.folders()).find((f) => f.parent_id === null && f.name === name);
    madeFolder.current = !existing;
    folder.current = (existing ?? (await client.createFolder(name, null))).id;
    return folder.current;
  }

  async function add(paper: ReviewPaper, question: string): Promise<boolean> {
    if (!paper.link || paper.library_paper_id) return false;
    setAdding((state) => ({ ...state, [paper.id]: { kind: "adding" } }));
    try {
      const added = await client.importLink(paper.link, await reviewFolder(question));
      madeFolder.current = false;
      patch(paper.id, { library_paper_id: added.id });
      setAdding((state) => {
        const rest = { ...state };
        delete rest[paper.id];
        return rest;
      });
      onLibraryChanged();
      return true;
    } catch (caught) {
      setAdding((state) => ({ ...state, [paper.id]: { kind: "failed", message: (caught as Error).message } }));
      if (madeFolder.current && folder.current) {
        // Don't leave an empty folder behind for a paper that never arrived.
        const empty = folder.current;
        folder.current = null;
        madeFolder.current = false;
        await client.deleteFolder(empty).catch(() => undefined);
        onLibraryChanged();
      }
      return false;
    }
  }

  async function addKept(question: string) {
    const wanted = papers.filter((p) => p.decision === "keep" && p.link && !p.library_paper_id);
    let done = 0;
    // One at a time: each add downloads a PDF, and arXiv asks for gentle traffic.
    for (const [index, paper] of wanted.entries()) {
      setBulk(`Adding ${index + 1} of ${wanted.length}…`);
      if (await add(paper, question)) done += 1;
    }
    setBulk(done === wanted.length ? null : `Added ${done} of ${wanted.length}. The others show why they failed.`);
  }

  // Keyboard screening: J and K move, Y keeps, N skips, A opens the abstract.
  useEffect(() => {
    if (review?.status !== "done") return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = event.key.toLowerCase();
      if (!["j", "k", "y", "n", "a"].includes(key) || !order.length) return;
      const at = current ? order.indexOf(current) : -1;
      if (key === "j" || key === "k") {
        const next = order[Math.max(0, Math.min(order.length - 1, at + (key === "j" ? 1 : at === -1 ? 1 : -1)))];
        setCurrent(next);
        list.current?.querySelector(`[data-paper="${next}"]`)?.scrollIntoView({ block: "nearest" });
        event.preventDefault();
        return;
      }
      const paper = papers.find((p) => p.id === current);
      if (!paper || at === -1) return;
      event.preventDefault();
      if (key === "a") {
        setOpen((ids) => toggled(ids, paper.id));
        return;
      }
      void decide(paper, key === "y" ? "keep" : "skip");
      // Move on, as a screener would, unless the paper just left this list.
      const next = order[at + 1];
      if (next && band !== "kept") {
        setCurrent(next);
        list.current?.querySelector(`[data-paper="${next}"]`)?.scrollIntoView({ block: "nearest" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [review?.status, order, current, papers, decide, band]);

  if (!review) {
    return (
      <div className="mapsPage">
        <header className="pageHeader">
          <button className="iconButton" onClick={onBack} aria-label="Back to literature review" title="Back">
            <ArrowLeft />
          </button>
          <h1 id="library-heading">Literature review</h1>
        </header>
        <p className="emptyState small" role={error ? "alert" : "status"}>
          {error ?? "Loading…"}
        </p>
      </div>
    );
  }

  const request: ReviewRequest = {
    question: review.question,
    year_from: review.year_from,
    year_to: review.year_to,
    depth: review.depth,
    queries: review.queries,
    criteria: review.criteria,
  };
  const stats = review.stats;
  const toAdd = papers.filter((p) => p.decision === "keep" && p.link && !p.library_paper_id).length;
  const download = (kind: "bib" | "ris" | "csv", which: "kept" | "all") => {
    window.location.href = reviewExportUrl(review.id, kind, which);
  };
  const exported = counts.kept ? `${plural(counts.kept, "kept paper")}` : `${plural(counts.relevant, "relevant paper")}`;

  return (
    <div className="mapsPage">
      <header className="pageHeader reviewHeader">
        <button className="iconButton" onClick={onBack} aria-label="Back to literature review" title="Back to all searches">
          <ArrowLeft />
        </button>
        <h1 id="library-heading" title={review.question}>
          {review.question}
        </h1>
        <span className="headerSpacer" />
        <ConfirmButton
          label="Delete"
          question="Delete this search and its screening? Papers you added stay in your library."
          onConfirm={() => void client.deleteReview(review.id).then(onDeleted, (caught: Error) => setError(caught.message))}
        />
        <button className="button" onClick={() => onRunAgain(request)}>
          Edit and run again
        </button>
        {review.status === "done" && papers.length > 0 && (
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
              { label: "BibTeX", hint: exported, onSelect: () => download("bib", "kept") },
              { label: "RIS", hint: `${exported}, for Zotero, EndNote or Mendeley`, onSelect: () => download("ris", "kept") },
              { label: "CSV", hint: `${exported}, with ratings and notes`, onSelect: () => download("csv", "kept") },
              "divider",
              {
                label: "Screening log (CSV)",
                hint: `All ${papers.length} papers read, with every rating`,
                onSelect: () => download("csv", "all"),
              },
            ]}
          />
        )}
      </header>

      <div className="mapsBody reviewBody">
        {review.status === "running" && <Progress review={review} />}

        {review.status === "failed" && (
          <div className="emptyState" role="alert">
            <h2>The search did not finish</h2>
            <p>{review.error}</p>
            <button className="button primary" onClick={() => onRunAgain(request)}>
              Run it again
            </button>
          </div>
        )}

        {review.status === "done" && (
          <>
            <p className="reviewSummary">
              <strong>{plural(counts.relevant, "paper")}</strong> answer the question and{" "}
              <strong>{NUMBER.format(counts.related)}</strong> more are related, out of {NUMBER.format(papers.length)} read
              {stats.unique ? ` and ${NUMBER.format(stats.unique)} found` : ""}. Published {yearRange(review.year_from, review.year_to)}.
            </p>
            {!!stats.failed?.length && (
              <p className="reviewNote">
                {unanswered(stats)} This search may have missed papers. Running it again later may find more.
              </p>
            )}

            <div className="reviewToolbar">
              <div className="bandTabs" role="tablist" aria-label="Which papers to show">
                {(
                  [
                    ["relevant", "Relevant"],
                    ["related", "Related"],
                    ["out", "Screened out"],
                    ["kept", "Kept"],
                  ] as Array<[Band, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    role="tab"
                    aria-selected={band === key}
                    className={band === key ? "active" : ""}
                    onClick={() => {
                      setBand(key);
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
              <span className="headerSpacer" />
              <Menu
                label="Group papers"
                buttonClassName="button"
                align="end"
                button={
                  <>
                    Group: {grouping === "relevance" ? "None" : grouping === "theme" ? "Theme" : "Year"} <ChevronDown />
                  </>
                }
                items={[
                  { label: "None", hint: "Best match first", checked: grouping === "relevance", onSelect: () => setGrouping("relevance") },
                  {
                    label: "Theme",
                    hint: review.themes.length ? "The strands of work in the field" : "Too few papers to group",
                    checked: grouping === "theme",
                    disabled: !review.themes.length,
                    onSelect: () => setGrouping("theme"),
                  },
                  { label: "Year", hint: "Newest first", checked: grouping === "year", onSelect: () => setGrouping("year") },
                ]}
              />
              {toAdd > 0 && (
                <button className="button primary" disabled={!!bulk?.startsWith("Adding")} onClick={() => void addKept(review.question)}>
                  <Plus /> Add {toAdd} kept to library
                </button>
              )}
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

            {review.themes.length > 0 && grouping !== "theme" && band !== "out" && (
              <p className="reviewThemes">
                <span className="hint">Themes in this literature:</span>
                {review.themes.map((theme) => (
                  <button key={theme.name} className="themeChip" title={theme.summary} onClick={() => setGrouping("theme")}>
                    {theme.name}
                  </button>
                ))}
              </p>
            )}

            <div ref={list}>
              {groups.length === 0 ? (
                <p className="emptyState small">
                  {query
                    ? `No papers here match “${query}”.`
                    : band === "kept"
                      ? "Nothing kept yet. Press Keep on the papers you want; they can then be exported or added to your library together."
                      : band === "relevant"
                        ? "No paper answered the question directly. Look under Related, or edit the search and run it again with broader wording."
                        : "No papers here."}
                </p>
              ) : (
                groups.map((group) => (
                  <section key={group.name || "all"} className="reviewGroup" aria-label={group.name || "Papers"}>
                    {group.name && (
                      <header>
                        <h2>
                          {group.name} <span className="count">{group.papers.length}</span>
                        </h2>
                        {group.summary && <p>{group.summary}</p>}
                      </header>
                    )}
                    <ol className="reviewList">
                      {group.papers.map((paper) => (
                        <PaperRow
                          key={paper.id}
                          paper={paper}
                          current={current === paper.id}
                          open={open.has(paper.id)}
                          adding={adding[paper.id]}
                          showTheme={grouping !== "theme"}
                          onFocus={() => setCurrent(paper.id)}
                          onToggle={() => setOpen((ids) => toggled(ids, paper.id))}
                          onDecide={(decision) => void decide(paper, decision)}
                          onAdd={() => void add(paper, review.question)}
                        />
                      ))}
                    </ol>
                  </section>
                ))
              )}
            </div>
            {groups.length > 0 && (
              <p className="hint reviewKeys">
                Keyboard: <kbd>J</kbd> <kbd>K</kbd> move, <kbd>Y</kbd> keep, <kbd>N</kbd> skip, <kbd>A</kbd> abstract.
              </p>
            )}
          </>
        )}

        {review.status !== "running" && review.queries.length > 0 && <SearchRecord review={review} />}
      </div>
    </div>
  );
}

function toggled(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

function Progress({ review }: { review: Review }) {
  const at = Math.max(0, STAGES.findIndex((stage) => stage.key === review.stage));
  const stats = review.stats;
  return (
    <div className="reviewProgress" role="status">
      <ol>
        {STAGES.map((stage, index) => (
          <li key={stage.key} className={index < at ? "done" : index === at ? "now" : ""}>
            <span className="stageMark" aria-hidden>
              {index < at ? <Check /> : index === at ? <span className="spinner" /> : null}
            </span>
            <span>
              {stage.label}
              {stage.key === "searching" && index < at && stats.unique !== undefined && (
                <span className="hint"> · {plural(stats.unique, "paper")} found</span>
              )}
              {stage.key === "screening" && index === at && stats.screening !== undefined && (
                <span className="hint"> · {stats.screening} to read</span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {review.queries.length > 0 && (
        <p className="hint">Searches: {review.queries.map((q) => `“${q}”`).join(", ")}</p>
      )}
      <p className="hint">You can leave this page. The search keeps running and is saved when it finishes.</p>
    </div>
  );
}

function PaperRow({
  paper,
  current,
  open,
  adding,
  showTheme,
  onFocus,
  onToggle,
  onDecide,
  onAdd,
}: {
  paper: ReviewPaper;
  current: boolean;
  open: boolean;
  adding: AddState | undefined;
  showTheme: boolean;
  onFocus: () => void;
  onToggle: () => void;
  onDecide: (decision: ReviewDecision) => void;
  onAdd: () => void;
}) {
  const band = bandOf(paper);
  return (
    <li
      data-paper={paper.id}
      className={`reviewPaper ${current ? "current" : ""} ${paper.decision === "skip" ? "skipped" : ""}`}
      onClick={onFocus}
    >
      <span
        className={`relScore ${band}`}
        title={paper.score === null ? "Could not be rated" : `Relevance ${paper.score} of 10`}
        aria-label={paper.score === null ? "Not rated" : `Relevance ${paper.score} of 10`}
      >
        {paper.score ?? "–"}
      </span>
      <div className="reviewPaperBody">
        <span className="mapPaperTitle">
          {paper.url ? (
            <a href={paper.url} target="_blank" rel="noreferrer" title="Open the paper's record">
              <MathText text={paper.title} />
            </a>
          ) : (
            <MathText text={paper.title} />
          )}
        </span>
        <span className="mapPaperMeta">
          {authorLine(paper.authors, paper.year)}
          {paper.venue ? ` · ${paper.venue}` : ""}
          {paper.citation_count ? ` · cited ${NUMBER.format(paper.citation_count)}` : ""}
        </span>
        {paper.reason && <span className="reviewReason"><MathText text={paper.reason} /></span>}
        {paper.quote && <q className="reviewQuote"><MathText text={paper.quote} /></q>}
        <span className="reviewTags">
          {paper.retracted && (
            <span className="pill retracted" title="The journal withdrew this paper. Don&apos;t rely on its findings.">
              Retracted
            </span>
          )}
          {showTheme && paper.theme && <span className="pill quiet">{paper.theme}</span>}
          {paper.found_by === "citations" && (
            <span className="pill quiet" title="Not returned by the searches. Found among the papers the best matches cite, or that cite them.">
              Found through citations
            </span>
          )}
          {!paper.abstract && (
            <span className="pill quiet" title="No service had an abstract for it, so it was rated on its title alone.">
              Rated on title only
            </span>
          )}
          {paper.abstract && (
            <button className="textButton" aria-expanded={open} onClick={onToggle}>
              {open ? "Hide abstract" : "Abstract"}
            </button>
          )}
          {adding?.kind === "failed" && <span className="error">Couldn&apos;t add: {adding.message}</span>}
        </span>
        {open && paper.abstract && <p className="reviewAbstract"><MathText text={paper.abstract} /></p>}
      </div>
      <div className="reviewActions">
        <button
          className={`button small ${paper.decision === "keep" ? "selected kept" : ""}`}
          aria-pressed={paper.decision === "keep"}
          onClick={() => onDecide("keep")}
        >
          {paper.decision === "keep" && <Check />} Keep
        </button>
        <button
          className={`button small ${paper.decision === "skip" ? "selected" : ""}`}
          aria-pressed={paper.decision === "skip"}
          onClick={() => onDecide("skip")}
        >
          {paper.decision === "skip" && <Close />} Skip
        </button>
        {paper.library_paper_id ? (
          <Link className="textButton" href={`/papers/${paper.library_paper_id}`}>
            Open in library
          </Link>
        ) : adding?.kind === "adding" ? (
          <span className="hint">
            <span className="spinner" aria-hidden /> Adding
          </span>
        ) : paper.link ? (
          <button className="textButton" onClick={onAdd}>
            Add to library
          </button>
        ) : (
          <span className="hint" title="No open PDF could be found. Open the record to get it from the publisher, then upload it.">
            No open PDF
          </span>
        )}
      </div>
    </li>
  );
}

/** What was searched and how many papers each step left: enough to check or repeat the search. */
function SearchRecord({ review }: { review: Review }) {
  const stats = review.stats;
  const sources = Object.entries(stats.sources ?? {});
  return (
    <details className="searchRecord">
      <summary>How this search was done</summary>
      <div className="searchRecordBody">
        <div>
          <h3>Searches</h3>
          <ol>
            {review.queries.map((query, index) => (
              <li key={query}>
                <span className="mono">{query}</span>
                {stats.per_query?.[index] !== undefined && <span className="hint"> · {plural(stats.per_query[index], "record")}</span>}
              </li>
            ))}
          </ol>
          <p className="hint">
            Each ran in every service, matched against titles and abstracts, published {yearRange(review.year_from, review.year_to)}.
            OpenAlex was asked for both the best matches and the most cited.
          </p>
        </div>
        <div>
          <h3>Inclusion criteria</h3>
          {review.criteria.length ? (
            <ul>
              {review.criteria.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          ) : (
            <p className="hint">None beyond the question itself.</p>
          )}
        </div>
        {stats.unique !== undefined && (
          <div>
            <h3>Counts</h3>
            <table className="countTable">
              <tbody>
                {sources.map(([source, count]) => (
                  <tr key={source}>
                    <td>Records from {SOURCE_NAMES[source] ?? source}</td>
                    <td>{NUMBER.format(count)}</td>
                  </tr>
                ))}
                {(stats.failed ?? [])
                  .filter((source) => !(source in (stats.sources ?? {})))
                  .map((source) => (
                    <tr key={source}>
                      <td>Records from {SOURCE_NAMES[source] ?? source}</td>
                      <td>no answer</td>
                    </tr>
                  ))}
                <tr>
                  <td>Different papers, after merging duplicates</td>
                  <td>{NUMBER.format(stats.unique)}</td>
                </tr>
                <tr>
                  <td>Read and rated, best search matches first</td>
                  <td>{NUMBER.format((stats.screened ?? 0) - (stats.from_citations ?? 0))}</td>
                </tr>
                <tr>
                  <td>Added by following citations, read and rated</td>
                  <td>{NUMBER.format(stats.from_citations ?? 0)}</td>
                </tr>
                <tr>
                  <td>Rated relevant (7 to 10)</td>
                  <td>{NUMBER.format(review.relevant)}</td>
                </tr>
                <tr>
                  <td>Rated related (4 to 6)</td>
                  <td>{NUMBER.format(review.related)}</td>
                </tr>
                {!!stats.not_screened && (
                  <tr>
                    <td>Found but not read (lower search matches)</td>
                    <td>{NUMBER.format(stats.not_screened)}</td>
                  </tr>
                )}
                {!!stats.unrated && (
                  <tr>
                    <td>Could not be rated</td>
                    <td>{NUMBER.format(stats.unrated)}</td>
                  </tr>
                )}
              </tbody>
            </table>
            <p className="hint">
              Ratings come from titles and abstracts only, so treat them as a first screen. This is a fast search, not a
              registered systematic review.
            </p>
          </div>
        )}
      </div>
    </details>
  );
}
