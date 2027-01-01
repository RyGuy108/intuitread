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
  type AIStatus,
  type Folder,
  type ReviewRequest,
  type ReviewSummary,
} from "@/lib/api";
import {
  bandCounts,
  bandOf,
  CHECK_AT_ONCE,
  checkResult,
  grouped,
  inBand,
  lines,
  matching,
  parseYear,
  yearRange,
  type Band,
  type Grouping,
} from "@/lib/review";
import { researchOf } from "@/lib/folder-path";
import { holds, type Place } from "@/lib/library-view";
import { writtenQuestions } from "@/lib/research-topic";
import { SOURCE_NAMES, listNames } from "@/lib/search-gaps";
import { useOnReturn } from "@/lib/use-on-return";
import { keepTyped, useTyped } from "@/lib/typed";
import { Adding } from "./adding";
import { ArrowLeft, Check, ChevronDown, Close, Download, PeopleIcon, Plus, QuoteIcon, Search } from "./icons";
import { Dialog } from "./dialog";
import { ConfirmButton } from "./inline-controls";
import { AskButton, CHAT_COVERS, ListChat, WithListChat } from "./list-chat";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { Byline, RecordTitle } from "./paper-record";
import { ReferenceList } from "./reference-list";
import { SearchGaps, SearchSteps, ServiceList } from "./search-progress";
import { TeamNotesLinks } from "./team-notes";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const NUMBER = new Intl.NumberFormat();

const listedPaper = (paper: ReviewPaper) => ({ ...paper, source_url: paper.url, created_at: "" });

const DEPTHS: Record<ReviewDepth, { label: string; hint: string }> = {
  quick: { label: "Quick", hint: "About 90 abstracts, a minute or two" },
  thorough: { label: "Thorough", hint: "About 180 abstracts, a few minutes" },
};

const STAGES: Array<{ key: string; label: string }> = [
  { key: "planning", label: "Wording the searches" },
  { key: "searching", label: "Searching OpenAlex, Semantic Scholar and arXiv" },
  { key: "screening", label: "Rating every abstract, then the strongest again" },
  { key: "citations", label: "Following citations from the best matches" },
  { key: "themes", label: "Grouping the relevant papers into themes" },
];

/** The same steps when the reader's own assistant does the rating: it rates each paper once. */
const ASSISTANT_STAGES: Record<string, string> = { screening: "Rating every abstract" };

const plural = (count: number, word: string) => `${NUMBER.format(count)} ${word}${count === 1 ? "" : "s"}`;

/** Literature review: start a search of the literature, or open a saved one. */
export function ReviewsHome({
  prefill,
  folders,
  place,
  onOpen,
}: {
  folders: Folder[];
  /** The workspace or folder whose reviews are listed, and that a new one is for. */
  place: Place;
  /** An earlier review's search, to change and run again. */
  prefill?: ReviewRequest | null;
  onOpen: (id: string) => void;
}) {
  const [every, setReviews] = useState<ReviewSummary[] | null>(null);
  const here = holds(folders, place);
  const reviews = every && every.filter((review) => here(review.folder_id));
  const [question, setQuestion] = useTyped("review", prefill?.question);
  const [from, setFrom] = useState(prefill?.year_from ? String(prefill.year_from) : "");
  const [to, setTo] = useState(prefill?.year_to ? String(prefill.year_to) : "");
  const [depth, setDepth] = useState<ReviewDepth>(prefill?.depth ?? "quick");
  const [own, setOwn] = useState(!!prefill);
  const [queries, setQueries] = useState(prefill?.queries.join("\n") ?? "");
  const [criteria, setCriteria] = useState(prefill?.criteria.join("\n") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overnight, setOvernight] = useState(false);
  const [ai, setAi] = useState<AIStatus | null>(null);
  const written = writtenQuestions(folders.filter((folder) => place.kind === "all" || here(folder.id)));
  const questionField = useRef<HTMLTextAreaElement>(null);
  // Offered while the field is empty or holds one of them, so a pick never replaces typed words.
  const offered = !question.trim() || written.some((own) => own.text === question) ? written : [];

  useEffect(() => {
    client.aiStatus().then(setAi, () => undefined);
    client.reviews().then(setReviews, (caught: Error) => setError(caught.message));
  }, []);

  useOnReturn(() => void client.reviews().then(setReviews, () => undefined));

  const badYear = (from.trim() !== "" && parseYear(from) === null) || (to.trim() !== "" && parseYear(to) === null);
  const backwards = !badYear && !!parseYear(from) && !!parseYear(to) && parseYear(from)! > parseYear(to)!;
  const canWait = !!ai?.can_wait && !!ai.savings?.includes("overnight");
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
        overnight: canWait && overnight,
        folder_id: place.kind === "folder" ? place.id : null,
      });
      keepTyped("review", "");
      onOpen(review.id);
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(false);
    }
  }

  async function move(review: ReviewSummary, folder_id: string | null) {
    setReviews((now) => now?.map((each) => (each.id === review.id ? { ...each, folder_id } : each)) ?? null);
    try {
      await client.moveReview(review.id, folder_id);
      setError(null);
    } catch (caught) {
      setReviews((now) => now?.map((each) => (each.id === review.id ? review : each)) ?? null);
      setError((caught as Error).message);
    }
  }
  const workspaces = folders.filter((folder) => !folder.parent_id).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="mapsPage">
      <div className="mapsBody withRail">
        <form
          className="mapCreate reviewForm"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <h2 className="formTitle">New search</h2>
          {ai?.provider === "custom" && (
            <p className="reviewNote">
              Experimental: your own model, {ai.model}, will write the searches and rate the papers. On a laptop this can take many
              minutes, and smaller models rate papers less reliably.
            </p>
          )}
          {ai?.provider === "demo" && (
            <p className="reviewNote">
              Demo mode: no AI is set up. The searches are real, but they use your question&apos;s own words and
              the ratings only count shared words. For real screening, choose Claude or ChatGPT under AI model in the library.
            </p>
          )}
          <label className="reviewField">
            <span>Research question</span>
            <textarea
              ref={questionField}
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
          {offered.length > 0 && (
            <div className="ownQuestions" role="group" aria-label="Use one of your research questions">
              <span className="hint">{offered.length === 1 ? "Use your research question" : "Use one of your research questions"}</span>
              <ul>
                {offered.map((own) => (
                  <li key={own.folder.id}>
                    <button
                      type="button"
                      aria-pressed={own.text === question}
                      onClick={() => {
                        setQuestion(own.text);
                        questionField.current?.focus();
                      }}
                    >
                      {own.text}
                    </button>
                    <span className="hint">{own.folder.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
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
                <label key={key} className="depthOption">
                  <input type="radio" name="review-depth" checked={depth === key} onChange={() => setDepth(key)} />
                  <span>
                    <strong>{DEPTHS[key].label}</strong>
                    <span className="hint">{DEPTHS[key].hint}</span>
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
          {canWait && (
            <label className="checkLine reviewOwn">
              <input type="checkbox" checked={overnight} onChange={(event) => setOvernight(event.target.checked)} />
              <span>
                Run overnight at half the AI price
                <small className="hint">Same models, same steps. It finishes when Claude has room, within a day or so.</small>
              </span>
            </label>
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

        <aside className="rail" aria-labelledby="review-method">
          <h2 id="review-method">How a search works</h2>
          <ol className="methodSteps">
            <li>Your question is worded as several database searches, with criteria for what belongs.</li>
            <li>Each search runs in OpenAlex, Semantic Scholar and arXiv, and duplicates are merged.</li>
            <li>Every abstract is rated from 0 to 10 against your question, with a reason and a sentence quoted from it.</li>
            <li>The strongest papers are rated again by the best model. You can have more of them checked afterwards.</li>
            <li>Citations of the best matches are followed to catch papers the searches missed.</li>
          </ol>
          <p>Every result is a real record. The searches and counts are saved, so you can report them or run them again.</p>
        </aside>

        <section className="mapList" aria-label="Saved searches">
          <h2 className="sectionLabel">Saved searches</h2>
          {reviews === null ? (
            !error && <p className="hint">Loading…</p>
          ) : reviews.length === 0 ? (
            <p className="hint">None yet. Each search is kept with its results, your keep and skip calls, and how it was run.</p>
          ) : (
            <table className="savedTable">
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  <th scope="col" className="num">Relevant</th>
                  <th scope="col" className="num">Related</th>
                  <th scope="col" className="num">Kept</th>
                  <th scope="col" className="date">Searched</th>
                  <th scope="col" className="workspaceCol">Workspace</th>
                </tr>
              </thead>
              <tbody>
                {reviews.map((review) => (
                  <tr key={review.id} onClick={() => onOpen(review.id)}>
                    <td>
                      <button
                        className="savedTitle"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpen(review.id);
                        }}
                      >
                        {review.question}
                      </button>
                    </td>
                    {review.status === "done" ? (
                      <>
                        <td className="num">{review.relevant}</td>
                        <td className="num">{review.related}</td>
                        <td className="num">{review.kept}</td>
                      </>
                    ) : (
                      <td className="num" colSpan={3}>
                        {review.status === "running" ? (review.overnight ? "Running overnight" : "Searching…") : "Did not finish"}
                      </td>
                    )}
                    <td className="date">{DATE_FORMAT.format(new Date(review.created_at))}</td>
                    <td className="workspaceCol" onClick={(event) => event.stopPropagation()}>
                      <select aria-label={`Workspace of “${review.question}”`} value={researchOf(folders, review.folder_id) ?? ""} onChange={(event) => void move(review, event.target.value || null)}>
                        <option value="">None</option>
                        {workspaces.map((folder) => (
                          <option key={folder.id} value={folder.id}>
                            {folder.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}

const REVIEW_STARTERS = [
  "Which five papers should I read first, and why?",
  "Where do these papers disagree?",
  "How do the main approaches differ?",
  "What might this search have missed?",
];

type AddState = { kind: "adding" } | { kind: "failed"; message: string };

/** One literature review: its progress while it runs, then the rated papers to go through. */
export function ReviewDetail({
  reviewId,
  onBack,
  onRunAgain,
  onDeleted,
  onLibraryChanged,
  onShare,
}: {
  reviewId: string;
  /** All are told the folder that the review is for. */
  onBack: (folderId?: string | null) => void;
  onRunAgain: (request: ReviewRequest) => void;
  onDeleted: (folderId?: string | null) => void;
  onLibraryChanged: () => void;
  /** Give a team a copy to screen together. Left out where there can be no teams. */
  onShare?: () => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [band, setBand] = useState<Band>("relevant");
  const [listing, setListing] = useState(false);
  const [grouping, setGrouping] = useState<Grouping>("relevance");
  const [query, setQuery] = useState("");
  const [theme, setTheme] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const [adding, setAdding] = useState<Record<string, AddState>>({});
  const [bulk, setBulk] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  // A paper the chat was asked to show, until its row is on screen.
  const [sought, setSought] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const folder = useRef<string | null>(null);
  // True while the folder was made here and nothing has landed in it yet.
  const madeFolder = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const record = useRef<HTMLDetailsElement>(null);

  const load = useCallback(
    () =>
      client.review(reviewId).then(
        (found) => {
          setReview(found);
          setError(null);
        },
        (caught: Error) => setError(caught.message),
      ),
    [reviewId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useOnReturn(() => void client.review(reviewId).then(setReview, () => undefined));

  // While the search runs, ask how far it has got.
  const running = review?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [running, load]);

  const papers = useMemo(() => review?.papers ?? [], [review]);
  const counts = useMemo(() => bandCounts(papers), [papers]);
  const banded = useMemo(
    // Best first, also after a closer look has changed some ratings.
    () => papers.filter((p) => inBand(p, band)).sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
    [papers, band],
  );
  const shown = useMemo(
    () => matching(theme ? banded.filter((p) => p.theme === theme) : banded, query),
    [banded, theme, query],
  );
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

  /** Have the best model rate papers that only have a quick first rating. */
  const checkMore = async (chosen: ReviewPaper[]) => {
    setChecking(true);
    setCheckNote(null);
    try {
      const after = await client.checkReviewPapers(reviewId, chosen.map((p) => p.id));
      // Only the rating: the reader may have kept or added a paper meanwhile.
      for (const { id, score, checked, reason, quote } of after) patch(id, { score, checked, reason, quote });
      setCheckNote(checkResult(chosen, after));
      setError(null);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setChecking(false);
    }
  };

  /** Bring a paper named in the chat into view, whichever tab, theme or filter hides it. */
  const showPaper = useCallback(
    (id: string) => {
      const paper = papers.find((p) => p.id === id);
      if (!paper) return;
      if (!shown.some((p) => p.id === id)) {
        setBand(bandOf(paper));
        setTheme(null);
        setQuery("");
      }
      setCurrent(id);
      setSought(id);
      // On a narrow window the chat covers the list.
      if (window.matchMedia(CHAT_COVERS).matches) setAsking(false);
    },
    [papers, shown],
  );

  useEffect(() => {
    if (!sought) return;
    list.current?.querySelector(`[data-paper="${sought}"]`)?.scrollIntoView({ block: "center" });
    setSought(null);
  }, [sought]);

  /** The folder this review's papers go into: one named after the question, made when first needed. */
  async function reviewFolder(question: string): Promise<string> {
    if (folder.current) return folder.current;
    const name = question.slice(0, 120).trim();
    const inside = review?.folder_id ?? null;
    const existing = (await client.folders()).find((f) => f.parent_id === inside && f.name === name);
    madeFolder.current = !existing;
    folder.current = (existing ?? (await client.createFolder(name, inside))).id;
    // The question stays with its papers. One too long for a folder is left to the folder's name.
    if (!existing && question.trim().length <= 300) await client.setFolderTopic(folder.current, question.trim()).catch(() => undefined);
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

  useScreeningKeys({
    enabled: review?.status === "done",
    order,
    current,
    list,
    stays: band !== "kept",
    onMove: setCurrent,
    onToggle: (id) => setOpen((ids) => toggled(ids, id)),
    onDecide: (id, decision) => {
      const paper = papers.find((p) => p.id === id);
      if (paper) void decide(paper, decision);
    },
  });

  if (!review) {
    return (
      <div className="mapsPage">
        <header className="pageHeader">
          <button className="iconButton" onClick={() => onBack()} aria-label="Back to literature review" title="Back">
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
    folder_id: review.folder_id,
  };
  const canAsk = review.status === "done" && papers.length > 0;
  const stats = review.stats;
  const unchecked = order.flatMap((id) => shown.filter((p) => p.id === id && !p.checked));
  const toAdd = papers.filter((p) => p.decision === "keep" && p.link && !p.library_paper_id).length;
  const download = (kind: "bib" | "ris" | "csv", which: "kept" | "all") => {
    window.location.href = reviewExportUrl(review.id, kind, which);
  };
  const exported = counts.kept ? `${plural(counts.kept, "kept paper")}` : `${plural(counts.relevant, "relevant paper")}`;

  return (
    <WithListChat
      open={asking && canAsk}
      chat={
        <ListChat
          path={`reviews/${review.id}`}
          open={asking}
          papers={papers}
          intro="Ask for guidance on these results. Answers link to the papers they mention."
          sees="Knows the abstracts, and searches for more when needed."
          starters={REVIEW_STARTERS}
          onShowPaper={showPaper}
          onAdded={onLibraryChanged}
          onChanged={() => {
            void load();
            onLibraryChanged();
          }}
          onClose={() => setAsking(false)}
        />
      }
    >
    <div className="mapsPage">
      {listing && (
        <Dialog title={`References: ${exported}`} className="referencesDialog" onClose={() => setListing(false)}>
          <ReferenceList name={review.question} papers={papers.filter((p) => (counts.kept ? p.decision === "keep" : bandOf(p) === "relevant")).map(listedPaper)} />
        </Dialog>
      )}
      <header className="pageHeader reviewHeader">
        <button className="iconButton" onClick={() => onBack(review.folder_id)} aria-label="Back to literature review" title="Back to the searches">
          <ArrowLeft />
        </button>
        <span className="crumb">Literature review</span>
        <span className="headerSpacer" />
        <ConfirmButton
          label="Delete"
          question="Delete this search and its screening? Papers you added stay in your library."
          onConfirm={() => void client.deleteReview(review.id).then(() => onDeleted(review.folder_id), (caught: Error) => setError(caught.message))}
        />
        <button className="button" onClick={() => onRunAgain(request)}>
          Edit search
        </button>
        {canAsk && onShare && (
          <button className="button" onClick={onShare}>
            <PeopleIcon /> Share with team
          </button>
        )}
        {canAsk && <AskButton open={asking} onToggle={() => setAsking(!asking)} />}
        {canAsk && (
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
              { label: "Reference list", hint: `${exported}, in any style`, icon: <QuoteIcon />, onSelect: () => setListing(true) },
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
        {toAdd > 0 && (
          <button className="button primary" disabled={!!bulk?.startsWith("Adding")} onClick={() => void addKept(review.question)}>
            <Plus /> Add {toAdd} kept to library
          </button>
        )}
      </header>

      <div className="mapsBody">
        <div className="docHead">
          <h1 id="library-heading">{review.question}</h1>
          <p>
            {review.status === "done" ? `Searched ${searched(stats)} on ` : "Started "}
            {DATE_FORMAT.format(new Date(review.created_at))}. {published(review)}
          </p>
        </div>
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
            {stats.stopped && (
              <p className="reviewNote" role="status">
                {stats.stopped} The papers it had rated by then are below.
              </p>
            )}
            <SearchFlow stats={stats} read={papers.length} relevant={counts.relevant} related={counts.related} />
            <SearchGaps
              answered={Object.keys(stats.sources ?? {})}
              failed={stats.failed ?? []}
              problems={stats.problems ?? {}}
            />

            <div className="reviewColumns">
              <div className="reviewMain">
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
                          setTheme(null);
                          setCurrent(null);
                          setCheckNote(null);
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

                {theme && (
                  <p className="activeFilter">
                    Showing the theme <strong>{theme}</strong>
                    <button className="textButton" onClick={() => setTheme(null)}>
                      Show all
                    </button>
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
                              showFirst={grouping !== "relevance"}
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
                {(unchecked.length > 0 || checkNote) && (
                  <div className="checkMore">
                    {unchecked.length > 0 && (
                      <>
                        <p>
                          {plural(unchecked.length, "paper")} here {unchecked.length === 1 ? "has" : "have"} only a first rating.
                        </p>
                        <button className="button" disabled={checking} onClick={() => void checkMore(unchecked.slice(0, CHECK_AT_ONCE))}>
                          {checking
                            ? "Checking…"
                            : unchecked.length === 1
                              ? "Check it closely"
                              : `Check ${unchecked.length > CHECK_AT_ONCE ? `the next ${CHECK_AT_ONCE}` : `all ${unchecked.length}`} closely`}
                        </button>
                      </>
                    )}
                    {checkNote && (
                      <p className="hint" role="status">
                        {checkNote}
                      </p>
                    )}
                  </div>
                )}
                {groups.length > 0 && (
                  <p className="hint reviewKeys">
                    Keyboard: <kbd>J</kbd> <kbd>K</kbd> move, <kbd>Y</kbd> keep, <kbd>N</kbd> skip, <kbd>A</kbd> abstract.
                  </p>
                )}
              </div>
              <aside className="rail reviewRail" aria-label="About these results">
                {review.themes.length > 0 && (
                  <section>
                    <h2>Themes</h2>
                    <ul className="themeList">
                      {review.themes.map(({ name, summary }) => {
                        const count = banded.filter((p) => p.theme === name).length;
                        return (
                          <li key={name}>
                            <button
                              aria-pressed={theme === name}
                              disabled={!count && theme !== name}
                              title={summary}
                              onClick={() => {
                                setTheme(theme === name ? null : name);
                                setCurrent(null);
                              }}
                            >
                              <span>{name}</span>
                              <span className="count">{count}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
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
                  <p>Ratings come from titles and abstracts only. Use them as a first screen. A paper with no abstract stays under Related, scoring 6 at most, until you check it and press Keep.</p>
                  <button
                    className="textButton"
                    onClick={() => {
                      if (!record.current) return;
                      record.current.open = true;
                      record.current.scrollIntoView({ block: "start" });
                    }}
                  >
                    See the full search method
                  </button>
                </section>
              </aside>
            </div>
          </>
        )}

        {review.status !== "running" && review.queries.length > 0 && <SearchRecord review={review} ref={record} />}
      </div>
    </div>
    </WithListChat>
  );
}

/** Keyboard screening: J and K move, Y keeps, N skips, A opens the abstract. */
export function useScreeningKeys(screening: {
  enabled: boolean;
  /** The papers on the page, from top to bottom. */
  order: string[];
  current: string | null;
  list: React.RefObject<HTMLElement | null>;
  /** Whether to move on after a call, as a screener would. */
  stays: boolean;
  onMove: (id: string) => void;
  onToggle: (id: string) => void;
  /** Left out for someone who may only look. */
  onDecide?: (id: string, decision: "keep" | "skip") => void;
}) {
  const latest = useRef(screening);
  useEffect(() => {
    latest.current = screening;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { enabled, order, current, list, stays, onMove, onToggle, onDecide } = latest.current;
      const target = event.target as HTMLElement | null;
      if (!enabled || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = event.key.toLowerCase();
      if (!["j", "k", "y", "n", "a"].includes(key) || !order.length) return;
      const at = current ? order.indexOf(current) : -1;
      const move = (id: string) => {
        onMove(id);
        list.current?.querySelector(`[data-paper="${id}"]`)?.scrollIntoView({ block: "nearest" });
      };
      if (key === "j" || key === "k") {
        move(order[Math.max(0, Math.min(order.length - 1, at + (key === "j" ? 1 : at === -1 ? 1 : -1)))]);
        event.preventDefault();
        return;
      }
      if (!current || at === -1) return;
      event.preventDefault();
      if (key === "a") return onToggle(current);
      onDecide?.(current, key === "y" ? "keep" : "skip");
      const next = order[at + 1];
      if (next && stays) move(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function toggled(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

function Progress({ review }: { review: Review }) {
  const { stage, stats } = review;
  const readSoFar = stats.to_read ? `${stats.read ?? 0} of ${plural(stats.to_read, "abstract")} read` : null;
  const again = stats.to_recheck ? `${stats.rechecked ?? 0} of ${stats.to_recheck} rated again` : null;
  const ratedSoFar = again ?? readSoFar;
  const details: Record<string, string | null> = {
    planning: review.queries.length ? `${review.queries.length} written` : null,
    searching: stats.unique !== undefined ? `${plural(stats.unique, "paper")} found` : null,
    screening: stage === "screening" ? ratedSoFar : stats.screening ? `${stats.screening} read` : null,
    citations: stage === "citations" ? ratedSoFar : null,
  };
  return (
    <SearchSteps
      current={stage}
      steps={STAGES.map((step) => ({
        ...step,
        label: (stats.by_assistant && ASSISTANT_STAGES[step.key]) || step.label,
        detail: details[step.key],
        body: step.key === "searching" && stats.services && <ServiceList services={stats.services} />,
      }))}
    >
      {review.queries.length > 0 && (
        <p className="hint">Searches: {review.queries.map((q) => `“${q}”`).join(", ")}</p>
      )}
      <p className="hint">
        {stats.by_assistant
          ? "Your own assistant is rating these papers, outside IntuitRead. The results appear here when it finishes."
          : review.overnight
            ? "This one runs overnight, at half the AI price, so a step can take hours. You can close IntuitRead: it goes on when you open it again."
          : "You can leave this page. The search keeps running and is saved when it finishes."}
      </p>
    </SearchSteps>
  );
}

export function PaperRow({
  paper,
  current,
  open,
  adding,
  showTheme,
  showFirst,
  onFocus,
  onToggle,
  onDecide,
  onAdd,
  said,
  add,
}: {
  paper: ReviewPaper;
  current: boolean;
  open: boolean;
  adding: AddState | undefined;
  showTheme: boolean;
  /** Say on the paper itself that it has only a first rating. */
  showFirst: boolean;
  onFocus: () => void;
  onToggle: () => void;
  /** Left out for someone who may only look. */
  onDecide?: (decision: ReviewDecision) => void;
  onAdd: () => void;
  /** In a team: what its members say about the paper. */
  said?: React.ReactNode;
  /** In a team: takes the place of the link to the library. */
  add?: React.ReactNode;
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
        role="img"
        aria-label={paper.score === null ? "Not rated" : `Relevance ${paper.score} of 10`}
      >
        {paper.score ?? "–"}
        {paper.score !== null && <small>/10</small>}
      </span>
      <div className="reviewPaperBody">
        <RecordTitle title={paper.title} url={paper.url} />
        <Byline authors={paper.authors} year={paper.year} venue={paper.venue}>
          {!!paper.citation_count && <span>Cited by {NUMBER.format(paper.citation_count)}</span>}
        </Byline>
        {paper.reason && <span className="recordReason"><MathText text={paper.reason} /></span>}
        {paper.quote && !open && <q className="reviewQuote" title="From the abstract, word for word"><MathText text={paper.quote} /></q>}
        {open && paper.abstract && <p className="reviewAbstract"><MathText text={paper.abstract} /></p>}
        {!!paper.team_notes.length && (
          <span className="reviewTags">
            <TeamNotesLinks on={paper.team_notes} />
          </span>
        )}
        <span className="reviewTags">
          {paper.abstract && (
            <button className="textButton" aria-expanded={open} onClick={onToggle}>
              {open ? "Hide abstract" : "Show abstract"}
            </button>
          )}
          {paper.retracted && (
            <span className="pill retracted" title="The journal withdrew this paper. Don&apos;t rely on its findings.">
              Retracted
            </span>
          )}
          {showFirst && !paper.checked && (
            <span title="Rated once, by a smaller and faster model.">First rating only</span>
          )}
          {showTheme && paper.theme && <span>{paper.theme}</span>}
          {paper.found_by === "citations" && (
            <span title="Not returned by the searches. Found among the papers the best matches cite, or that cite them.">
              Found through citations
            </span>
          )}
          {!paper.abstract && (
            <span title="No service had an abstract for it, so it was rated on its title alone and can score 6 at most. Open the paper, and press Keep if it belongs.">
              Rated on title only
            </span>
          )}
          {adding?.kind === "failed" && <span className="error">Couldn&apos;t add: {adding.message}</span>}
        </span>
        {said}
      </div>
      <div className="reviewActions">
        {onDecide && <span className="decision" role="group" aria-label="Your call">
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
        </span>}
        {add !== undefined ? (
          add
        ) : paper.library_paper_id ? (
          <Link className="textButton" href={`/papers/${paper.library_paper_id}`}>
            Open in library
          </Link>
        ) : adding?.kind === "adding" ? (
          <Adding />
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

export const published = (review: Pick<Review, "year_from" | "year_to">) =>
  review.year_from || review.year_to
    ? `Papers published ${yearRange(review.year_from, review.year_to)}.`
    : "Papers from any year.";

/** The databases that answered, for the line under the question. */
const searched = (stats: Review["stats"]) =>
  listNames(Object.keys(stats.sources ?? {}).map((s) => SOURCE_NAMES[s] ?? s)) || "the literature";

/** How many papers each step left, in the order a review's flow diagram reports them. */
export function SearchFlow({
  stats,
  read,
  relevant,
  related,
}: {
  stats: Review["stats"];
  read: number;
  relevant: number;
  related: number;
}) {
  const steps: Array<{ label: string; count: number | undefined; note?: string }> = [
    { label: "Records found", count: stats.found },
    { label: "Without duplicates", count: stats.unique },
    {
      label: "Abstracts read",
      count: read,
      note: stats.from_citations ? `${NUMBER.format(stats.from_citations)} found through citations` : undefined,
    },
    { label: "Relevant", count: relevant, note: `${NUMBER.format(related)} more related` },
  ];
  return (
    <dl className="searchFlow">
      {steps.map(
        ({ label, count, note }) =>
          count !== undefined && (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {NUMBER.format(count)}
                {note && <span>{note}</span>}
              </dd>
            </div>
          ),
      )}
    </dl>
  );
}

/** What was searched and how many papers each step left: enough to check or repeat the search. */
export function SearchRecord({ review, ref }: { review: Omit<Review, "papers"> & { papers: ReviewPaper[] }; ref?: React.Ref<HTMLDetailsElement> }) {
  const stats = review.stats;
  const sources = Object.entries(stats.sources ?? {});
  const firstOnly = review.papers.filter((p) => !p.checked).length;
  return (
    <details className="searchRecord" ref={ref}>
      <summary>
        Search method <ChevronDown className="foldChevron" />
      </summary>
      <div className="searchRecordBody">
        <div>
          <h3>Searches</h3>
          <ol>
            {review.queries.map((query, index) => (
              <li key={query}>
                {query}
                {stats.per_query?.[index] !== undefined && <span className="hint"> {plural(stats.per_query[index], "record")}</span>}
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
                {firstOnly > 0 && (
                  <tr>
                    <td>Of those read, with only a first rating by the smaller model</td>
                    <td>{NUMBER.format(firstOnly)}</td>
                  </tr>
                )}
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
              {stats.by_assistant && "Your own assistant worded the searches and rated the papers, outside IntuitRead. "}
              Ratings come from titles and abstracts only, so treat them as a first screen. This is a fast search, not a
              registered systematic review.
            </p>
          </div>
        )}
      </div>
    </details>
  );
}
