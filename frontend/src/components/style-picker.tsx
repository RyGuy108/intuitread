"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { CitablePaper } from "@/lib/citation";
import { STYLES } from "@/lib/citation";
import { loadFormatter, registerStyle } from "@/lib/citation-engine";
import { setCitePrefs, useCitePrefs } from "@/lib/cite-prefs";
import { fetchStyle, keepStyle, searchStyles, styleFromFile, styleIndex, type AddedStyle, type ListedStyle } from "@/lib/cite-styles";

import { Dialog } from "./dialog";
import { Search, Upload } from "./icons";

/** A made-up article, to show what a style looks like. */
const EXAMPLE: CitablePaper = {
  title: "The effect of sleep on memory",
  authors: ["Maria Santos", "James Lee"],
  year: 2024,
  venue: "Journal of Examples",
  volume: "12",
  issue: "3",
  page_range: "45-67",
  doi: "10.1000/example",
  arxiv_id: null,
  source_url: null,
  entry_type: "article-journal",
};

interface Preview {
  id: string;
  label: string;
  inText: string;
  html: string;
  /** Left out for a style that comes with the app. */
  added: AddedStyle | null;
}

/** Find any journal's citation style by name, or open a .csl file. */
export function StylePicker({ onClose }: { onClose: () => void }) {
  const prefs = useCitePrefs();
  const [query, setQuery] = useState("");
  const [styles, setStyles] = useState<ListedStyle[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  // Only the style asked for last is shown, however long an earlier one took.
  const asked = useRef(0);

  useEffect(() => {
    styleIndex().then(setStyles, (caught: Error) => setError(caught.message));
  }, []);
  const found = useMemo(() => searchStyles(styles ?? [], query), [styles, query]);

  async function show(name: string, find: () => Promise<{ id: string; label: string } | AddedStyle>) {
    const turn = ++asked.current;
    setLoading(name);
    setError(null);
    setPreview(null);
    try {
      const style = await find();
      const added = "xml" in style ? style : null;
      // Tried under a name of its own, so that a new version of a file is not hidden by the old one.
      const trial = added ? `preview-${turn}-${style.id}` : style.id;
      if (added) await registerStyle(trial, added.xml);
      const format = await loadFormatter(added ? undefined : trial);
      let shown: Preview;
      try {
        shown = { id: style.id, label: style.label, inText: format.inText(EXAMPLE, trial), html: format.reference(EXAMPLE, trial).html, added };
      } catch {
        throw new Error("This style could not be read. Try another one.");
      }
      if (turn === asked.current) setPreview(shown);
    } catch (caught) {
      if (turn === asked.current) setError((caught as Error).message);
    } finally {
      if (turn === asked.current) setLoading(null);
    }
  }

  function use(style: Preview) {
    if (style.added) keepStyle(style.added);
    setCitePrefs({ style: style.id });
    onClose();
  }

  return (
    <Dialog title="Citation style" className="styleDialog" onClose={onClose}>
      <label className="searchField">
        <Search />
        <span className="visuallyHidden">Search styles by journal, publisher or name</span>
        <input
          type="search"
          autoFocus
          placeholder="Search by journal, university or style"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {query.trim() ? (
        <ul className="styleResults" aria-label="Styles found">
          {found.map((style) => (
            <li key={style.id}>
              <button
                type="button"
                aria-pressed={preview?.id === style.id}
                onClick={() => void show(style.title, () => fetchStyle(style))}
              >
                {style.title}
              </button>
            </li>
          ))}
          {styles && !found.length && <li className="hint">No style has these words in its name. Ask the journal for its .csl file, or look for the publisher&rsquo;s name.</li>}
          {!styles && !error && <li className="hint">Loading the list…</li>}
        </ul>
      ) : (
        <p className="hint">
          {styles ? `${new Intl.NumberFormat().format(styles.length)} styles, from the collection that Zotero uses.` : "Loading the list…"} You are using{" "}
          {STYLES.find((style) => style.id === prefs.style)?.label ?? "a style you added"}.
        </p>
      )}
      {loading && (
        <p className="hint" role="status">
          <span className="spinner" aria-hidden /> Getting {loading}…
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <div className="stylePreview" role="status">
          <h3>{preview.label}</h3>
          <p>{preview.inText}</p>
          <p dangerouslySetInnerHTML={{ __html: preview.html }} />
        </div>
      )}
      <div className="styleActions">
        <input
          ref={file}
          type="file"
          accept=".csl,.xml"
          hidden
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            if (chosen) void show(chosen.name, () => styleFromFile(chosen));
          }}
        />
        <button type="button" className="button" onClick={() => file.current?.click()}>
          <Upload /> Open a .csl file
        </button>
        <span className="headerSpacer" />
        <button type="button" className="button primary" disabled={!preview} onClick={() => preview && use(preview)}>
          Use this style
        </button>
      </div>
    </Dialog>
  );
}
