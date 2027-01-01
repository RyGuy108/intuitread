"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fetchPdfAhead } from "@/lib/ahead";
import {
  client,
  type AIStatus,
  type ClaimEvidence,
  type DraftCheck,
  type DraftCheckRequest,
  type DraftCheckSummary,
  type DraftCite,
  type DraftClaim,
  type DraftVerdict,
  type Folder,
  type SkippedSentence,
} from "@/lib/api";
import { citeKey, latexCite } from "@/lib/citation";
import { loadFormatter } from "@/lib/citation-engine";
import { useCitePrefs } from "@/lib/cite-prefs";
import { claimGroups, evidenceLabel, inTab, isLatex, missingWorks, verdictOf, type DraftTab } from "@/lib/draft-check";
import { authorsAndYear } from "@/lib/format";
import { sourceHref } from "@/lib/passage-link";
import { shownQuote } from "@/lib/quotes";
import { useOnReturn } from "@/lib/use-on-return";
import { keepTyped, useTyped } from "@/lib/typed";
import { useCopy } from "./cite-tools";
import { ArrowLeft, Check, Copy, Upload } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { SearchSteps } from "./search-progress";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const NUMBER = new Intl.NumberFormat();
/** As the server takes them. */
const MAX_CHARS = 160_000;
const MIN_CHARS = 20;
const FILES = ".docx,.pdf,.tex,.md,.markdown,.txt";

const plural = (count: number, word: string) => `${NUMBER.format(count)} ${word}${count === 1 ? "" : "s"}`;

/** Paste or open a draft to have its claims checked, or go back to one that was. */
export function DraftChecksHome({
  prefill,
  folders,
  workspace,
  paperCount,
  onOpen,
}: {
  /** A draft that was checked before, to change and check again. */
  prefill?: DraftCheckRequest | null;
  /** Those of the open workspace. */
  folders: Array<{ folder: Folder; depth: number }>;
  /** Where sources are looked for unless another place is chosen. */
  workspace: string | null;
  /** Null until the library has loaded. */
  paperCount: number | null;
  onOpen: (id: string) => void;
}) {
  const [allChecks, setAllChecks] = useState<DraftCheckSummary[] | null>(null);
  // Those of this workspace, and those that looked in all of them.
  const checks = allChecks && allChecks.filter((check) => !check.folder_id || folders.some(({ folder }) => folder.id === check.folder_id));
  const [title, setTitle] = useTyped("draft.title", prefill?.title);
  const [text, setText] = useTyped("draft.text", prefill?.text);
  const [folderId, setFolderId] = useState(prefill ? (prefill.folder_id ?? "") : (workspace ?? ""));
  const [busy, setBusy] = useState<"reading" | "starting" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ai, setAi] = useState<AIStatus | null>(null);
  const [dropping, setDropping] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    client.aiStatus().then(setAi, () => undefined);
    client.draftChecks().then(setAllChecks, (caught: Error) => setError(caught.message));
  }, []);

  useOnReturn(() => void client.draftChecks().then(setAllChecks, () => undefined));

  const length = text.trim().length;
  const ready = length >= MIN_CHARS && length <= MAX_CHARS && paperCount !== 0;

  async function open(chosen: File | undefined) {
    if (!chosen) return;
    setBusy("reading");
    setError(null);
    try {
      const read = await client.readDraftFile(chosen);
      setTitle(read.title);
      setText(read.text);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function start() {
    if (!ready || busy) return;
    setBusy("starting");
    setError(null);
    try {
      const check = await client.checkDraft({ title: title.trim(), text: text.trim(), folder_id: folderId || null });
      keepTyped("draft.title", "");
      keepTyped("draft.text", "");
      onOpen(check.id);
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(null);
    }
  }

  return (
    <div className="mapsPage">
      <header className="pageHeader">
        <h1 id="library-heading">Check a draft</h1>
      </header>
      <div className="mapsBody withRail">
        <form
          className="mapCreate reviewForm"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <h2 className="formTitle">Your draft</h2>
          {paperCount === 0 && (
            <p className="reviewNote">Your library is empty. Add the papers your draft cites first, so there is something to check it against.</p>
          )}
          {ai?.provider === "custom" && (
            <p className="reviewNote">
              Experimental: your own model, {ai.model}, will do the checking. It takes one claim at a time, which can take many
              minutes, and smaller models misjudge claims more often.
            </p>
          )}
          {ai?.provider === "demo" && (
            <p className="reviewNote">
              Demo mode: no AI is set up, so claims are only matched to sentences that share their words. For a real check,
              choose Claude or ChatGPT under AI model in Settings.
            </p>
          )}
          <label className="reviewField">
            <span>Paste it with its reference list, or drop a file here</span>
            <textarea
              className={`draftText ${dropping ? "dropping" : ""}`}
              rows={14}
              value={text}
              disabled={busy === "reading"}
              placeholder="A paragraph, a section or the whole paper. Citations such as (Vaswani et al., 2017), [12], \cite{vaswani2017} and @vaswani2017 are recognized."
              onChange={(event) => setText(event.target.value)}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                event.stopPropagation();
                setDropping(true);
              }}
              onDragLeave={() => setDropping(false)}
              onDrop={(event) => {
                setDropping(false);
                if (!event.dataTransfer.files.length) return;
                event.preventDefault();
                event.stopPropagation();
                void open(event.dataTransfer.files[0]);
              }}
            />
          </label>
          <div className="draftFile">
            <input
              ref={file}
              type="file"
              hidden
              accept={FILES}
              onChange={(event) => {
                void open(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <button type="button" className="button" disabled={!!busy} onClick={() => file.current?.click()}>
              <Upload /> {busy === "reading" ? "Reading the file…" : "Open a file"}
            </button>
            <span className={length > MAX_CHARS ? "error" : "hint"}>
              {length > MAX_CHARS
                ? `This is ${NUMBER.format(length)} characters, and ${NUMBER.format(MAX_CHARS)} can be checked at once. Check one chapter or section at a time.`
                : "Word, PDF, LaTeX, Markdown or plain text"}
            </span>
          </div>
          <div className="reviewOptions">
            <label className="reviewField draftTitle">
              <span>Title (optional)</span>
              <input value={title} maxLength={300} onChange={(event) => setTitle(event.target.value)} />
            </label>
            {folders.length > 0 && (
              <label className="reviewField">
                <span>Look for uncited sources in</span>
                <select value={folderId} onChange={(event) => setFolderId(event.target.value)}>
                  {folders.map(({ folder, depth }) => (
                    <option key={folder.id} value={folder.id}>
                      {"\u00a0\u00a0".repeat(depth)}
                      {folder.name}
                    </option>
                  ))}
                  <option value="">All workspaces</option>
                </select>
              </label>
            )}
          </div>
          <div className="reviewSubmit">
            <button className="button primary" type="submit" disabled={!!busy || !ready}>
              {busy === "starting" ? "Starting…" : "Check the claims"}
            </button>
            {error && (
              <span className="error" role="alert">
                {error}
              </span>
            )}
          </div>
        </form>

        <aside className="rail" aria-labelledby="draft-method">
          <h2 id="draft-method">How a check works</h2>
          <ol className="methodSteps">
            <li>Your citations are matched to the papers in your library.</li>
            <li>The AI picks out the statements that need a source, leaving out what you did yourself.</li>
            <li>For each one, the cited papers and the rest of your library are searched for the closest passages.</li>
            <li>The AI judges the claim from those passages alone. Nothing counts as support without an exact sentence and its page.</li>
          </ol>
          <p>It won&rsquo;t write or reword anything. What to change is up to you.</p>
          <p>
            Your draft is kept in your library until you delete it.
            {ai?.provider !== "demo" && ai?.provider !== "custom" && " Checking sends it to the AI you chose, and nowhere else."}
          </p>
        </aside>

        <section className="mapList" aria-label="Checked drafts">
          <h2 className="sectionLabel">Checked drafts</h2>
          {checks === null ? (
            !error && <p className="hint">Loading…</p>
          ) : checks.length === 0 ? (
            <p className="hint">None yet. Each check is kept with your draft as it was, so you can compare after you revise.</p>
          ) : (
            <table className="savedTable">
              <thead>
                <tr>
                  <th scope="col">Draft</th>
                  <th scope="col" className="num">Claims</th>
                  <th scope="col" className="num">To look at</th>
                  <th scope="col" className="date">Checked</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((check) => {
                  const all = Object.values(check.counts).reduce((sum, count) => sum + count, 0);
                  return (
                    <tr key={check.id} onClick={() => onOpen(check.id)}>
                      <td>
                        <button
                          className="savedTitle"
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpen(check.id);
                          }}
                        >
                          {check.title}
                        </button>
                      </td>
                      {check.status === "done" ? (
                        <>
                          <td className="num">{all}</td>
                          <td className="num">{all - (check.counts.supported ?? 0)}</td>
                        </>
                      ) : (
                        <td className="num" colSpan={2}>
                          {check.status === "running" ? "Checking…" : "Did not finish"}
                        </td>
                      )}
                      <td className="date">{DATE_FORMAT.format(new Date(check.created_at))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}

const TABS: Array<[DraftTab, string]> = [
  ["look", "To look at"],
  ["supported", "Supported"],
  ["all", "In draft order"],
];

/** One draft: its claims as they are checked, then all of them to go through. */
export function DraftCheckDetail({
  checkId,
  claim: soughtClaim,
  folderName,
  onBack,
  onCheckAgain,
  onDeleted,
}: {
  checkId: string;
  /** The claim to come back to, from the paper that was opened from it. */
  claim?: number;
  folderName: (id: string) => string | undefined;
  onBack: () => void;
  onCheckAgain: (request: DraftCheckRequest) => void;
  onDeleted: () => void;
}) {
  const [check, setCheck] = useState<DraftCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<DraftTab | null>(null);
  const sought = useRef(soughtClaim);

  const load = useCallback(
    () =>
      client.draftCheck(checkId).then(
        (found) => {
          setCheck(found);
          setError(null);
        },
        (caught: Error) => setError(caught.message),
      ),
    [checkId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // The papers may have been read or added to meanwhile, but a finished check stays as it is.
  const running = check?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [running, load]);

  const claims = useMemo(() => check?.claims ?? [], [check]);
  const back = claims.find((claim) => claim.number === soughtClaim);
  const first: DraftTab = back?.verdict === "supported" || (!!claims.length && claims.every((c) => c.verdict === "supported")) ? "supported" : "look";
  const tab = picked ?? first;
  const groups = useMemo(() => claimGroups(claims, tab), [claims, tab]);
  const missing = useMemo(() => missingWorks(claims), [claims]);

  useEffect(() => {
    if (!sought.current || !claims.length) return;
    document.getElementById(`claim-${sought.current}`)?.scrollIntoView({ block: "center" });
    sought.current = undefined;
  }, [claims]);

  if (!check) {
    return (
      <div className="mapsPage">
        <header className="pageHeader reviewHeader">
          <button className="iconButton" onClick={onBack} aria-label="Back to all drafts" title="Back to all drafts">
            <ArrowLeft />
          </button>
          <span className="crumb">Check a draft</span>
        </header>
        <div className="mapsBody">
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : (
            <p className="hint">Loading…</p>
          )}
        </div>
      </div>
    );
  }

  const { stats } = check;
  const request: DraftCheckRequest = { title: check.title, text: check.text, folder_id: check.folder_id };
  const folder = check.folder_id ? folderName(check.folder_id) : undefined;
  const latex = isLatex(check.text);
  const notChecked = Math.max(0, (stats.sentences ?? 0) - claims.length);

  return (
    <div className="mapsPage">
      <header className="pageHeader reviewHeader">
        <button className="iconButton" onClick={onBack} aria-label="Back to all drafts" title="Back to all drafts">
          <ArrowLeft />
        </button>
        <span className="crumb">Check a draft</span>
        <span className="headerSpacer" />
        <ConfirmButton
          label="Delete"
          question="Delete this draft and its check?"
          onConfirm={() => void client.deleteDraftCheck(check.id).then(onDeleted, (caught: Error) => setError(caught.message))}
        />
        <button className="button" onClick={() => onCheckAgain(request)}>
          Edit and check again
        </button>
      </header>

      <div className="mapsBody">
        <div className="docHead">
          <h1 id="library-heading">{check.title}</h1>
          {check.status === "done" && (
            <p>
              {plural(stats.sentences ?? 0, "sentence")} read on {DATE_FORMAT.format(new Date(check.created_at))}:{" "}
              {plural(claims.length, "claim")} checked against {plural(stats.papers ?? 0, "paper")}
              {notChecked > 0 && `, ${notChecked} not checked`}.
              {folder && ` Uncited sources were looked for in “${folder}”.`}
            </p>
          )}
          <Notices check={check} />
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {running && (
          <SearchSteps
            current={stats.stage ?? "reading"}
            steps={[
              { key: "reading", label: "Matching your citations to your papers" },
              { key: "claims", label: "Picking out the claims that need a source" },
              {
                key: "checking",
                label: "Checking each claim against the papers",
                detail: stats.to_check !== undefined ? `${stats.checked ?? 0} of ${stats.to_check}` : null,
              },
            ]}
          />
        )}

        {check.status === "failed" && (
          <div className="emptyState" role="alert">
            <h2>The check did not finish</h2>
            <p>{check.error}</p>
            <button className="button primary" onClick={() => onCheckAgain(request)}>
              Check it again
            </button>
          </div>
        )}

        {check.status === "done" && !claims.length && (
          <div className="emptyState">
            <h2>No claims that need a source</h2>
            <p>Nothing in this draft says something that a reader would expect a citation for.</p>
          </div>
        )}
        {check.status === "done" && !claims.length && <Skipped sentences={stats.skipped} open />}

        {claims.length > 0 && (
          <div className="reviewColumns">
            <div className="reviewMain">
              <div className="reviewToolbar">
                <div className="bandTabs" role="tablist" aria-label="Which claims to show">
                  {TABS.map(([key, label]) => (
                    <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? "active" : ""} onClick={() => setPicked(key)}>
                      {label} <span className="count">{claims.filter((claim) => inTab(claim, key)).length}</span>
                    </button>
                  ))}
                </div>
              </div>
              {groups.length === 0 ? (
                <p className="emptyState small">
                  {running
                    ? "Nothing here yet."
                    : tab === "look"
                      ? "Nothing to look at: every claim is supported by a paper you cite."
                      : "No claim could be matched to a sentence in a paper you cite."}
                </p>
              ) : (
                groups.map((group) => (
                  <section key={group.key} className="reviewGroup" aria-label={group.title || "Claims"}>
                    {group.title && (
                      <header>
                        <h2>
                          {group.title} {tab !== "all" && <span className="count">{group.claims.length}</span>}
                        </h2>
                        {group.about && <p>{group.about}</p>}
                      </header>
                    )}
                    <ol className="claimList">
                      {group.claims.map((claim) => (
                        <Claim key={claim.number} claim={claim} checkId={check.id} latex={latex} inOrder={tab === "all"} />
                      ))}
                    </ol>
                  </section>
                ))
              )}
              {check.status === "done" && <Skipped sentences={stats.skipped} />}
            </div>
            <aside className="rail reviewRail" aria-label="About this check">
              {missing.length > 0 && (
                <section>
                  <h2>Cited, but not in your library</h2>
                  <ul className="criteriaList missingWorks">
                    {missing.map((label) => (
                      <li key={label}>{label}</li>
                    ))}
                  </ul>
                  <p>Add their PDFs and check again to have these claims checked.</p>
                </section>
              )}
              <section>
                <h2>How far to trust this</h2>
                <p>
                  Quotes are the papers&rsquo; exact words. Which claims need a source, and whether a sentence backs one, is the
                  AI&rsquo;s judgment, so open the page before you change anything.
                </p>
                <p>
                  Passages are found by the words they share with your claim. One that says the same in very different words can be
                  missed.
                </p>
              </section>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

const WHY_SKIPPED: Record<NonNullable<SkippedSentence["why"]> | "unsaid", string> = {
  own: "Your own work",
  opinion: "Opinion, aim or outline",
  known: "Common knowledge",
  names: "Only names a method or tool",
  unsaid: "Passed over by the AI",
};

/** The sentences that nothing was looked up for, so that a claim among them is not taken as checked. */
function Skipped({ sentences, open }: { sentences?: SkippedSentence[]; open?: boolean }) {
  if (!sentences?.length) return null;
  return (
    <details className="skippedSentences" open={open}>
      <summary>
        Not checked <span className="count">{sentences.length}</span>
      </summary>
      <p className="hint">The AI took these to need no source, and nothing was looked up for them. If one does, check it by itself.</p>
      <ul>
        {sentences.map(({ number, text, why }) => (
          <li key={number}>
            <span>{WHY_SKIPPED[why ?? "unsaid"]}</span>
            <MathText text={text} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What was left out or could not be read, and what to do about it. */
function Notices({ check: { stats, status } }: { check: DraftCheck }) {
  if (status !== "done") return null;
  const notes = [
    stats.list_missing &&
      "This draft cites papers by number, but has no reference list to look the numbers up in. Paste the list along with it and check again.",
    !!stats.left_out && `Only the first claims were checked. ${plural(stats.left_out, "more claim")} came after them: check that part of the draft by itself.`,
    !!stats.failed &&
      (stats.stopped
        ? `${stats.stopped} ${plural(stats.failed, "claim")} could not be checked.`
        : `${plural(stats.failed, "claim")} could not be checked because the AI did not answer. Check again to retry.`),
    !!stats.own?.length && `“${stats.own[0]}” in your library looks like a copy of this draft, so it was left out as a source.`,
  ].filter((note): note is string => !!note);
  return notes.map((note) => (
    <p key={note} className="reviewNote" role="status">
      {note}
    </p>
  ));
}

function Claim({ claim, checkId, latex, inOrder }: { claim: DraftClaim; checkId: string; latex: boolean; inOrder: boolean }) {
  const cited = new Set(claim.evidence.filter((e) => e.cited).map((e) => e.paper_id));
  // The works that no quote below comes from.
  const works = claim.cites.filter((cite) => !cite.paper_id || !cited.has(cite.paper_id));
  const back = `draft=${checkId}&claim=${claim.number}`;
  return (
    <li id={`claim-${claim.number}`} className={`claim ${claim.verdict}`}>
      {inOrder ? <Verdict id={claim.verdict} /> : claim.section && <p className="claimPlace">{claim.section}</p>}
      <p className="claimText">
        <MathText text={claim.text} />
      </p>
      {claim.note && (
        <div className="claimNote">
          <Markdown text={claim.note} />
        </div>
      )}
      {claim.failed && <p className="claimNote">The AI did not answer for this one. Check again to retry.</p>}
      {claim.evidence.map((evidence, index) => (
        <Evidence key={index} claim={claim} evidence={evidence} back={back} latex={latex} />
      ))}
      {works.length > 0 && (
        <ul className="claimCites">
          {works.map((cite) => (
            <CitedWork key={cite.label} cite={cite} also={cited.size > 0} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Verdict({ id }: { id: DraftVerdict }) {
  return <p className={`claimPlace verdict-${id}`}>{verdictOf(id).short}</p>;
}

function CitedWork({ cite, also }: { cite: DraftCite; also: boolean }) {
  return (
    <li>
      {cite.unread === "not_in_library" ? "Not in your library: " : also ? "Also cites " : "Cites "}
      {cite.paper_id ? (
        <Link href={`/papers/${cite.paper_id}`} prefetch={false}>
          <MathText text={cite.title} />
        </Link>
      ) : (
        cite.title || cite.label
      )}
      {cite.unread === "no_text" && ", which has no text to search (a scan)"}
    </li>
  );
}

function Evidence({ claim, evidence, back, latex }: { claim: DraftClaim; evidence: ClaimEvidence; back: string; latex: boolean }) {
  const { paper_id, page_number, page_end, quote } = evidence;
  const label = evidenceLabel(claim, evidence);
  const words = (
    <>
      <span className="passagePage">p. {page_number}</span>
      <span className="passageText">
        <span className="passageLabel">
          {label && <strong>{label}: </strong>}
          {authorsAndYear(evidence.authors, evidence.year)} <MathText text={evidence.title} />
        </span>
        <span className="passageQuote">
          <MathText text={shownQuote(quote)} />
        </span>
      </span>
    </>
  );
  return (
    <div className="claimEvidence">
      {paper_id ? (
        <Link
          className="passage"
          prefetch={false}
          href={sourceHref({ paper_id, page_number, page_end, quote, kind: "text", note: "" }, back)}
          onMouseEnter={() => fetchPdfAhead(paper_id)}
          onFocus={() => fetchPdfAhead(paper_id)}
        >
          {words}
        </Link>
      ) : (
        <div className="passage gone" title="This paper is no longer in your library">
          {words}
        </div>
      )}
      {paper_id && !evidence.cited && evidence.stance === "supports" && <CopyCitation paperId={paper_id} latex={latex} />}
    </div>
  );
}

/** Copies the citation to paste into the draft, in the style the reader cites in. */
function CopyCitation({ paperId, latex }: { paperId: string; latex: boolean }) {
  const prefs = useCitePrefs();
  const [copied, copy] = useCopy();
  const [failed, setFailed] = useState(false);
  const citation = async () => {
    const paper = await client.paper(paperId);
    return latex ? latexCite(prefs.command, citeKey(paper)) : (await loadFormatter(prefs.style)).inText(paper, prefs.style);
  };
  return (
    <button
      type="button"
      className="textButton quiet"
      // The formatter is large: have it ready by the time of the click.
      onMouseEnter={() => void (latex ? undefined : loadFormatter(prefs.style).catch(() => undefined))}
      onClick={() => {
        setFailed(false);
        citation().then(
          (text) => copy("citation", text),
          () => setFailed(true),
        );
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : failed ? "Could not copy. Try again" : "Copy citation"}
    </button>
  );
}
