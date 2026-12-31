"use client";

import { useEffect, useRef, useState } from "react";

import { client, type OutsideSource, type OutsideSourcePatch } from "@/lib/api";
import { ENTRY_TYPES } from "@/lib/citation";

import { Dialog } from "./dialog";
import { Search } from "./icons";

interface Form {
  title: string;
  authors: string;
  year: string;
  entry_type: string;
  venue: string;
  source_url: string;
  doi: string;
  volume: string;
  issue: string;
  page_range: string;
  publisher: string;
}

type Details = Partial<Omit<OutsideSource, "id" | "created_at">>;

const toForm = (source: Details): Form => ({
  title: source.title ?? "",
  authors: (source.authors ?? []).join("\n"),
  year: source.year ? String(source.year) : "",
  entry_type: source.entry_type ?? "webpage",
  venue: source.venue ?? "",
  source_url: source.source_url ?? source.published_url ?? "",
  doi: source.doi ?? "",
  volume: source.volume ?? "",
  issue: source.issue ?? "",
  page_range: source.page_range ?? "",
  publisher: source.publisher ?? "",
});

/** Add or correct a source that is not in the library: an article, a website, a book, a report. */
export function OutsideSourceDialog({
  source,
  query: asked = "",
  onSave,
  onClose,
}: {
  /** The source to correct; without one, a new one is added. */
  source?: OutsideSource;
  /** What to look up at once. */
  query?: string;
  onSave: (saved: OutsideSource) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(asked);
  const [form, setForm] = useState<Form>(() => toForm(source ?? {}));
  const [extra, setExtra] = useState<Pick<OutsideSourcePatch, "arxiv_id" | "details_source">>({});
  // The form comes once there is something in it, or when the reader would rather type.
  const [typing, setTyping] = useState(!!source);
  const [looking, setLooking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [found, setFound] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (field: keyof Form) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setForm((now) => ({ ...now, [field]: event.target.value }));
    setExtra((now) => ({ ...now, details_source: "manual" }));
  };

  async function lookUp(text: string) {
    if (!text.trim()) return;
    setLooking(true);
    setError(null);
    setFound(null);
    try {
      const details = await client.lookUpSource(text.trim());
      setForm(toForm(details));
      setExtra({ arxiv_id: details.arxiv_id, details_source: (details.source as OutsideSourcePatch["details_source"]) ?? null });
      setFound(details.title ? "Found it. Check the details, then add it." : "This page couldn’t be read. Fill in what it is.");
    } catch (caught) {
      setError(`${(caught as Error).message} You can fill in the details yourself.`);
      setForm((now) => (now.title ? now : { ...now, title: /^(https?:|10\.)/.test(text) ? "" : text.trim(), source_url: /^https?:/.test(text) ? text.trim() : "" }));
    } finally {
      setLooking(false);
      setTyping(true);
    }
  }
  const first = useRef(asked && !source ? asked : null);
  useEffect(() => {
    if (first.current) void lookUp(first.current);
    first.current = null;
  }, []);

  const year = form.year.trim() ? Number(form.year) : null;
  const yearBad = year !== null && (!Number.isInteger(year) || year < 1000 || year > 2200);
  const linkBad = !/^(https?:\/\/\S+)?$/.test(form.source_url.trim());
  const type = ENTRY_TYPES.find(({ value }) => value === form.entry_type) ?? ENTRY_TYPES[0];
  const ready = !!form.title.trim() && !yearBad && !linkBad;

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    const text = Object.fromEntries(Object.entries(form).map(([field, value]) => [field, value.trim() || null])) as unknown as OutsideSourcePatch;
    const details = {
      ...text,
      ...extra,
      title: form.title.trim(),
      year,
      authors: form.authors
        .split("\n")
        .map((name) => name.trim())
        .filter(Boolean),
    };
    try {
      onSave(await (source ? client.updateOutsideSource(source.id, details) : client.addOutsideSource(details)));
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  const field = (name: keyof Form, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label key={name}>
      <span>{label}</span>
      <input value={form[name]} onChange={set(name)} maxLength={300} {...props} />
    </label>
  );
  const page = form.entry_type === "webpage";
  return (
    <Dialog title={source ? "Edit this source" : "Add an outside source"} onClose={onClose}>
      {!source && (
        <form
          className="lookupRow"
          onSubmit={(event) => {
            event.preventDefault();
            void lookUp(query);
          }}
        >
          <label htmlFor="source-lookup">Web address, DOI, arXiv ID or title</label>
          <div>
            <input id="source-lookup" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="https://…" maxLength={1000} />
            <button type="submit" className="button" disabled={looking || !query.trim()}>
              <Search /> {looking ? "Looking…" : "Look up"}
            </button>
          </div>
          <p className="hint">
            For an article, website, book or report that isn’t in your library. It is kept, so you can cite it in every notebook.{" "}
            {!typing && (
              <button type="button" className="textButton" onClick={() => setTyping(true)}>
                Fill in the details yourself
              </button>
            )}
          </p>
          {found && (
            <p className="lookupFound" role="status">
              {found}
            </p>
          )}
        </form>
      )}
      {typing && (
        <form
          className="detailsForm"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="wide">
            <span>Title</span>
            <input value={form.title} onChange={set("title")} maxLength={500} required />
          </label>
          <label className="wide">
            <span>Authors</span>
            <textarea value={form.authors} onChange={set("authors")} rows={Math.min(6, Math.max(2, form.authors.split("\n").length))} spellCheck={false} />
            <small>One per line. Put an organization in braces: {"{World Health Organization}"}.</small>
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
          <label className="wide">
            <span>Web address</span>
            <input value={form.source_url} onChange={set("source_url")} maxLength={1000} spellCheck={false} aria-invalid={linkBad} />
            {linkBad && <small className="fieldError">Enter a full web address, starting with https://.</small>}
          </label>
          {!page && field("doi", "DOI", { spellCheck: false, maxLength: 200 })}
          {!page && field("publisher", "Publisher")}
          {!page && field("volume", "Volume", { maxLength: 50 })}
          {!page && field("issue", "Issue", { maxLength: 50 })}
          {!page && field("page_range", "Pages", { maxLength: 50 })}
          {error && (
            <p className="error wide" role="alert">
              {error}
            </p>
          )}
          <div className="detailsActions wide">
            <button type="button" className="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="button primary" disabled={!ready || saving || looking}>
              {saving ? "Saving…" : source ? "Save" : "Add source"}
            </button>
          </div>
        </form>
      )}
      {!typing && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
