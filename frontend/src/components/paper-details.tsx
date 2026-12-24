"use client";

import { useEffect, useRef, useState } from "react";

import type { DetailsPatch, FoundDetails } from "@/lib/api";
import { defaultCiteKey, ENTRY_TYPES, entryType, type CitablePaper } from "@/lib/citation";

import { Close, Search } from "./icons";

interface Form {
  title: string;
  authors: string;
  year: string;
  entry_type: string;
  venue: string;
  volume: string;
  issue: string;
  page_range: string;
  publisher: string;
  doi: string;
  arxiv_id: string;
  published_url: string;
  cite_key: string;
}

const SOURCE_NAMES: Record<string, string> = { crossref: "Crossref", arxiv: "arXiv", openalex: "OpenAlex" };

function toForm(paper: CitablePaper): Form {
  return {
    title: paper.title,
    authors: paper.authors.join("\n"),
    year: paper.year ? String(paper.year) : "",
    entry_type: entryType(paper),
    venue: paper.venue ?? "",
    volume: paper.volume ?? "",
    issue: paper.issue ?? "",
    page_range: paper.page_range ?? "",
    publisher: paper.publisher ?? "",
    doi: paper.doi ?? "",
    arxiv_id: paper.arxiv_id ?? "",
    published_url: paper.published_url ?? "",
    cite_key: paper.cite_key ?? "",
  };
}

/**
 * Correct a paper's bibliographic details, or look its record up again by DOI, arXiv ID or
 * title. A record that is found only fills in the form: nothing is saved until the reader saves.
 */
export function PaperDetailsDialog({
  paper,
  note,
  team,
  onLookUp,
  onSave,
  onClose,
}: {
  paper: CitablePaper;
  /** Who else a correction reaches. */
  note?: string;
  /** The team that also cites this paper, to correct it there too. */
  team?: string;
  onLookUp: (query: string) => Promise<FoundDetails>;
  /** Saves everything on the form, or only what the reader changed for the team. Closes it too. */
  onSave: (details: DetailsPatch, forTeam: DetailsPatch | null) => Promise<void>;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Form>(() => toForm(paper));
  // Where the form's values came from: a lookup's source until the reader changes a field.
  const [source, setSource] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [looking, setLooking] = useState(false);
  const [found, setFound] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [withTeam, setWithTeam] = useState(true);
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialog.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, []);

  const set = (field: keyof Form) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setForm((current) => ({ ...current, [field]: event.target.value }));
    if (field !== "cite_key") setSource("manual");
  };

  function fill(record: FoundDetails) {
    setForm((current) => ({
      ...current,
      title: record.title,
      authors: record.authors.join("\n"),
      year: record.year ? String(record.year) : "",
      entry_type: record.entry_type ?? current.entry_type,
      venue: record.venue ?? "",
      volume: record.volume ?? "",
      issue: record.issue ?? "",
      page_range: record.page_range ?? "",
      publisher: record.publisher ?? "",
      doi: record.doi ?? "",
      // A published record rarely names the arXiv copy; keep the one already known.
      arxiv_id: record.arxiv_id ?? current.arxiv_id,
      published_url: record.published_url ?? "",
    }));
    setSource(record.source ?? "manual");
    setFound(`Found in ${SOURCE_NAMES[record.source ?? ""] ?? "the record"}. Check the details below, then save.`);
  }

  function lookUp() {
    setLooking(true);
    setError(null);
    setFound(null);
    onLookUp(query.trim())
      .then(fill, (caught: Error) => setError(caught.message))
      .finally(() => setLooking(false));
  }

  const authors = form.authors
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean);
  const year = form.year.trim() ? Number(form.year) : null;
  const yearBad = year !== null && (!Number.isInteger(year) || year < 1000 || year > 2200);
  const linkBad = !/^(https?:\/\/\S+)?$/.test(form.published_url.trim());
  const keyBad = !/^[A-Za-z0-9_:.+/-]*$/.test(form.cite_key.trim());
  const type = ENTRY_TYPES.find((t) => t.value === form.entry_type) ?? ENTRY_TYPES[0];
  const automaticKey = defaultCiteKey({ title: form.title, authors, year: yearBad ? null : year, venue: null, doi: null, arxiv_id: null, source_url: null });
  const before = toForm(paper);
  const changed = (Object.keys(form) as Array<keyof Form>).filter((field) => form[field].trim() !== before[field].trim());

  function save() {
    if (!form.title.trim() || yearBad || linkBad || keyBad) return;
    if (!changed.length) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    const detailsChanged = changed.some((field) => field !== "cite_key");
    const text = Object.fromEntries(Object.entries(form).map(([field, value]) => [field, value.trim()])) as unknown as Form;
    const details = { ...text, authors, year };
    const from = detailsChanged ? { details_source: source ?? "manual" } : {};
    const corrected = Object.fromEntries(changed.map((field) => [field, details[field]]));
    onSave({ ...details, ...from }, team && withTeam ? { ...corrected, ...from } : null).catch((caught: Error) => {
      setError(caught.message);
      setSaving(false);
    });
  }

  return (
    <div
      className="modalBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        className="detailsDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="details-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="equationHead">
          <h2 id="details-title">Citation details</h2>
          <button type="button" className="iconButton small" onClick={onClose} aria-label="Close">
            <Close />
          </button>
        </div>

        {note && <p className="hint">{note}</p>}
        <form
          className="lookupRow"
          onSubmit={(event) => {
            event.preventDefault();
            lookUp();
          }}
        >
          <label htmlFor="details-lookup">Look up the record</label>
          <div>
            <input
              id="details-lookup"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="DOI, arXiv ID or title"
              maxLength={500}
            />
            <button type="submit" className="button" disabled={looking}>
              <Search /> {looking ? "Looking…" : "Look up"}
            </button>
          </div>
          <p className="hint">
            Searches Crossref, arXiv and OpenAlex. Leave it empty to search with this PDF&rsquo;s own DOI and title. To cite the published
            version of a preprint, paste its DOI.
          </p>
          {found && (
            <p className="lookupFound" role="status">
              {found}
            </p>
          )}
        </form>

        <form
          className="detailsForm"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label className="wide">
            <span>Title</span>
            <input value={form.title} onChange={set("title")} maxLength={500} required />
          </label>
          <label className="wide">
            <span>Authors</span>
            <textarea value={form.authors} onChange={set("authors")} rows={Math.min(8, Math.max(3, authors.length + 1))} spellCheck={false} />
            <small>
              One per line, as &ldquo;Given Family&rdquo; or &ldquo;Family, Given&rdquo;. Put a group in braces: {"{LIGO Scientific Collaboration}"}.
            </small>
          </label>
          <label>
            <span>Type</span>
            <select value={form.entry_type} onChange={set("entry_type")}>
              {ENTRY_TYPES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Year</span>
            <input value={form.year} onChange={set("year")} inputMode="numeric" maxLength={4} aria-invalid={yearBad} />
            {yearBad && <small className="fieldError">Enter a four-digit year.</small>}
          </label>
          <label className="wide">
            <span>{type.venueLabel}</span>
            <input value={form.venue} onChange={set("venue")} maxLength={300} />
          </label>
          <label>
            <span>Volume</span>
            <input value={form.volume} onChange={set("volume")} maxLength={50} />
          </label>
          <label>
            <span>Issue</span>
            <input value={form.issue} onChange={set("issue")} maxLength={50} />
          </label>
          <label>
            <span>Pages</span>
            <input value={form.page_range} onChange={set("page_range")} maxLength={50} placeholder="770-778" />
          </label>
          <label>
            <span>Publisher</span>
            <input value={form.publisher} onChange={set("publisher")} maxLength={300} />
          </label>
          <label>
            <span>DOI</span>
            <input value={form.doi} onChange={set("doi")} maxLength={200} spellCheck={false} placeholder="10.1038/nature14539" />
          </label>
          <label>
            <span>arXiv ID</span>
            <input value={form.arxiv_id} onChange={set("arxiv_id")} maxLength={50} spellCheck={false} placeholder="1706.03762" />
          </label>
          <label className="wide">
            <span>Published page</span>
            <input
              value={form.published_url}
              onChange={set("published_url")}
              maxLength={1000}
              spellCheck={false}
              placeholder="https://proceedings.neurips.cc/…"
              aria-invalid={linkBad}
            />
            {linkBad ? (
              <small className="fieldError">Enter a full web address, starting with https://.</small>
            ) : (
              <small>For a paper with no DOI: its page in the proceedings, cited instead of the arXiv copy.</small>
            )}
          </label>
          <label className="wide">
            <span>BibTeX key</span>
            <input value={form.cite_key} onChange={set("cite_key")} maxLength={120} spellCheck={false} placeholder={automaticKey} aria-invalid={keyBad} />
            {keyBad ? (
              <small className="fieldError">Use letters, digits and - _ : . + / only.</small>
            ) : (
              <small>Leave it empty to use {automaticKey}.</small>
            )}
          </label>
          {team && (
            <label className="wide checkLine">
              <input type="checkbox" checked={withTeam} onChange={(event) => setWithTeam(event.target.checked)} />
              <span>
                Correct it for {team} too
                <small>What you change here also changes in the team&rsquo;s reference list and in teammates&rsquo; copies.</small>
              </span>
            </label>
          )}
          {error && (
            <p className="error wide" role="alert">
              {error}
            </p>
          )}
          <div className="detailsActions wide">
            <button type="button" className="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="button primary" disabled={saving || !form.title.trim() || yearBad || linkBad || keyBad}>
              {saving ? "Saving…" : "Save details"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
