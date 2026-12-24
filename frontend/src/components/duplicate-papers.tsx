"use client";

import { useMemo, useState } from "react";

import { client, READING_STATUS, type DuplicateGroup, type PaperSummary } from "@/lib/api";
import { groupKey, leaveAlone, leftAlone, workIn } from "@/lib/duplicates";

import { MathText } from "./math-text";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** Papers the library has more than once, each with a way to bring its copies together. */
export function DuplicatePapers({
  groups,
  folderName,
  onMerged,
}: {
  groups: DuplicateGroup[];
  folderName: (id: string | null) => string;
  onMerged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>(leftAlone);
  const shown = useMemo(() => groups.filter((group) => !dismissed.includes(groupKey(group))), [groups, dismissed]);
  if (!shown.length) return null;

  const titles = shown.length === 1 ? shown[0].copies[0].paper.title : null;
  return (
    <section className="duplicatesPanel" aria-label="Duplicate papers">
      <div className="duplicatesHead">
        <span>
          {titles ? (
            <>
              <strong>
                <MathText text={titles} />
              </strong>{" "}
              is in your library {shown[0].copies.length} times, so its notes and progress are split.
            </>
          ) : (
            <>{shown.length} papers are in your library more than once, so their notes and progress are split.</>
          )}
        </span>
        <button className="button small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Close" : "Review copies"}
        </button>
      </div>
      {open &&
        shown.map((group) => (
          <CopyChooser
            key={groupKey(group)}
            group={group}
            titled={shown.length > 1}
            folderName={folderName}
            onMerged={onMerged}
            onLeave={() => {
              leaveAlone(groupKey(group));
              setDismissed((keys) => [...keys, groupKey(group)]);
            }}
          />
        ))}
    </section>
  );
}

const origin = (paper: PaperSummary) =>
  [paper.year, paper.venue ?? (paper.arxiv_id ? `arXiv:${paper.arxiv_id}` : null)].filter(Boolean).join(", ");

function CopyChooser({
  group,
  titled,
  folderName,
  onMerged,
  onLeave,
}: {
  group: DuplicateGroup;
  /** Show the title: with one group the notice above has it. */
  titled: boolean;
  folderName: (id: string | null) => string;
  onMerged: () => Promise<void>;
  onLeave: () => void;
}) {
  // The copy with the most of the reader's work in it comes first.
  const [keep, setKeep] = useState(group.copies[0].paper.id);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = group.copies.filter((copy) => copy.paper.id !== keep).map((copy) => copy.paper.id);
  const rest = others.length === 1 ? "the other copy" : `the other ${others.length} copies`;

  async function merge() {
    setBusy(true);
    setError(null);
    try {
      await client.mergeDuplicates(keep, others);
      await onMerged();
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <fieldset className="copyChooser" disabled={busy}>
      <legend className={titled ? "" : "visuallyHidden"}>
        <MathText text={group.copies[0].paper.title} />
      </legend>
      {group.copies.map((copy) => (
        <label key={copy.paper.id} className="copyChoice">
          <input
            type="radio"
            name={groupKey(group)}
            checked={keep === copy.paper.id}
            onChange={() => {
              setKeep(copy.paper.id);
              setConfirming(false);
            }}
          />
          <span>
            <span className="copyFacts">
              <strong>{keep === copy.paper.id ? "Keep this copy" : "Merge into the kept copy"}</strong>
              <span>
                {copy.paper.page_count} pages, added {DATE_FORMAT.format(new Date(copy.paper.created_at))}
              </span>
              {origin(copy.paper) && <span>{origin(copy.paper)}</span>}
            </span>
            <span className="copyWork">
              {READING_STATUS[copy.paper.reading_status]}, {workIn(copy)}. In {folderName(copy.paper.folder_id)}.
            </span>
          </span>
        </label>
      ))}
      <p className="hint">
        Highlights, notes, chat, your summary and reading progress move to the copy you keep. Reading maps follow it too.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="copyActions">
        {confirming ? (
          <>
            <span>Merge, then delete {rest} and its PDF? This can&rsquo;t be undone.</span>
            <button type="button" className="button small danger" autoFocus onClick={() => void merge()}>
              {busy ? "Merging…" : "Merge and delete"}
            </button>
            <button type="button" className="button small" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button small primary" onClick={() => setConfirming(true)}>
              Merge {group.copies.length} copies
            </button>
            <button type="button" className="textButton quiet" onClick={onLeave}>
              Keep them separate
            </button>
          </>
        )}
      </div>
    </fieldset>
  );
}
