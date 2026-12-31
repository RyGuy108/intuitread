"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Paper } from "@/lib/api";
import {
  citeKey,
  LATEX_COMMANDS,
  latexCite,
  missingDetails,
  STYLES,
  type Locator,
} from "@/lib/citation";
import { loadFormatter, type Formatter } from "@/lib/citation-engine";
import { citedQuote, wordedStyle } from "@/lib/cited-copy";
import { setCitePrefs, useCitePrefs } from "@/lib/cite-prefs";
import { findStyle, useAddedStyles } from "@/lib/cite-styles";
import { laterComponent } from "@/lib/later";
import { saveFile } from "@/lib/save-file";

import { Check, Copy, Download, Pencil } from "./icons";

const StylePicker = laterComponent(() => import("./style-picker").then((code) => code.StylePicker));

const SOURCES: Record<string, string> = {
  crossref: "Details from Crossref, the publisher's record.",
  arxiv: "Details from arXiv.",
  openalex: "Details from OpenAlex.",
  zotero: "Details from your Zotero library.",
  manual: "Details as you edited them.",
  pdf: "Details read off the PDF, so some may be missing or wrong.",
};

/** Copy text, and optionally the same thing as rich text so italics survive a paste into Word. */
export function useCopy(): [string | null, (key: string, text: string, html?: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return [
    copied,
    (key, text, html) => {
      const done = () => {
        setCopied(key);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(null), 1600);
      };
      const plain = () => navigator.clipboard?.writeText(text).then(done, () => undefined);
      if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const item = new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        });
        void navigator.clipboard.write([item]).then(done, plain);
      } else void plain();
    },
  ];
}

/** The formatter for a style, loaded on first use. `error` is set when it could not be loaded. */
export function useFormatter(style: string): { format: Formatter | null; error: string | null } {
  const [state, setState] = useState<{ style: string; format: Formatter | null; error: string | null }>({
    style,
    format: null,
    error: null,
  });
  useEffect(() => {
    let cancelled = false;
    loadFormatter(style).then(
      (format) => !cancelled && setState({ style, format, error: null }),
      () => !cancelled && setState({ style, format: null, error: "The citation tools could not be loaded. Check your connection and try again." }),
    );
    return () => {
      cancelled = true;
    };
  }, [style]);
  // While another style loads, the old formatter has not got it yet.
  return state.style === style ? state : { format: null, error: null };
}

/** The choice that opens the search through every style. */
const MORE = "more";

export function StyleSelect({ id }: { id?: string }) {
  const prefs = useCitePrefs();
  const added = useAddedStyles();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <select
        id={id}
        aria-label="Citation style"
        value={prefs.style}
        onChange={(event) => (event.target.value === MORE ? setPicking(true) : setCitePrefs({ style: event.target.value }))}
      >
        {[...STYLES, ...added].map((style) => (
          <option key={style.id} value={style.id}>
            {style.label}
          </option>
        ))}
        <option value={MORE}>Any journal or style…</option>
      </select>
      {/* Over the whole page: a panel or a popup this is in would cut it off, and a label would
          take its clicks. */}
      {picking && createPortal(<StylePicker onClose={() => setPicking(false)} />, document.body)}
    </>
  );
}

export function DialectSelect() {
  const prefs = useCitePrefs();
  return (
    <span className="segmented" role="group" aria-label="Entry format">
      {(["bibtex", "biblatex"] as const).map((value) => (
        <button
          key={value}
          type="button"
          className={prefs.dialect === value ? "active" : ""}
          aria-pressed={prefs.dialect === value}
          onClick={() => setCitePrefs({ dialect: value })}
        >
          {value === "bibtex" ? "BibTeX" : "BibLaTeX"}
        </button>
      ))}
    </span>
  );
}

function CommandSelect({ id }: { id?: string }) {
  const prefs = useCitePrefs();
  return (
    <select id={id} aria-label="LaTeX command" value={prefs.command} onChange={(event) => setCitePrefs({ command: event.target.value })}>
      {LATEX_COMMANDS.map((command) => (
        <option key={command.id} value={command.id}>
          \{command.id}
          {command.package === "plain" ? "" : ` (${command.package})`}
        </option>
      ))}
    </select>
  );
}

function CopyButton({ copied, onCopy, label }: { copied: boolean; onCopy: () => void; label: string }) {
  return (
    <button type="button" className="button small" onClick={onCopy} aria-label={copied ? "Copied" : `Copy ${label}`}>
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/**
 * Everything needed to cite the open paper: the in-text citation, the full reference, the LaTeX
 * command and the BibTeX entry, in the reader's style. Used by the Cite button and the Overview.
 */
export function CiteTools({ paper, onEdit }: { paper: Paper; onEdit: () => void }) {
  const prefs = useCitePrefs();
  const { format, error } = useFormatter(prefs.style);
  const [copied, copy] = useCopy();
  const style = findStyle(prefs.style);
  const key = citeKey(paper);
  const out = useMemo(() => {
    if (!format) return null;
    try {
      return {
        inText: format.inText(paper, prefs.style),
        reference: format.reference(paper, prefs.style),
        bib: format.bibtex(paper, prefs.dialect),
        failed: false,
      };
    } catch {
      return { inText: "", reference: { text: "", html: "" }, bib: "", failed: true };
    }
  }, [format, paper, prefs.style, prefs.dialect]);
  const latex = latexCite(prefs.command, key);
  const missing = missingDetails(paper);

  return (
    <div className="citeTools2">
      <div className="citeOptions">
        <label>
          <span>Style</span>
          <StyleSelect />
        </label>
        <label>
          <span>LaTeX command</span>
          <CommandSelect />
        </label>
      </div>
      {error || out?.failed ? (
        <p className="error" role="alert">
          {error ?? "This paper's details could not be formatted. Check them under Edit details."}
        </p>
      ) : !out ? (
        <p className="hint" role="status">
          <span className="spinner" aria-hidden /> Formatting…
        </p>
      ) : (
        <dl className="citeRows">
          <div className="citeRow">
            <dt>In-text citation</dt>
            <dd>
              <span className="citeValue">{out.inText}</span>
              <CopyButton copied={copied === "intext"} onCopy={() => copy("intext", out.inText)} label="in-text citation" />
            </dd>
            {style.numeric && (
              <dd className="citeNote">{style.label} numbers its citations in the order you cite them, so replace the 1 with this paper&rsquo;s number in your list.</dd>
            )}
          </div>
          <div className="citeRow">
            <dt>Full reference</dt>
            <dd>
              <span className="citeValue reference" dangerouslySetInnerHTML={{ __html: out.reference.html }} />
              <CopyButton
                copied={copied === "reference"}
                onCopy={() => copy("reference", out.reference.text, out.reference.html)}
                label="full reference"
              />
            </dd>
          </div>
          <div className="citeRow">
            <dt>LaTeX citation</dt>
            <dd>
              <code className="citeValue">{latex}</code>
              <CopyButton copied={copied === "latex"} onCopy={() => copy("latex", latex)} label="LaTeX citation" />
            </dd>
          </div>
          <div className="citeRow">
            <dt>
              <DialectSelect />
              <span className="citeRowActions">
                <button type="button" className="textButton" onClick={() => saveFile(`${key}.bib`, `${out.bib}\n`)} title="Download as a .bib file">
                  <Download /> .bib
                </button>
                <button
                  type="button"
                  className="textButton"
                  onClick={() => format && saveFile(`${key}.ris`, format.ris(paper))}
                  title="Download as RIS, for EndNote, Zotero or Mendeley"
                >
                  <Download /> .ris
                </button>
                <CopyButton copied={copied === "bib"} onCopy={() => copy("bib", out.bib)} label={prefs.dialect === "bibtex" ? "BibTeX entry" : "BibLaTeX entry"} />
              </span>
            </dt>
            <dd>
              <pre className="citationText">{out.bib}</pre>
            </dd>
          </div>
        </dl>
      )}
      <p className={`citeSource ${missing.length ? "incomplete" : ""}`}>
        <span>
          {missing.length > 0 && <strong>Missing: {missing.join(", ")}. </strong>}
          {SOURCES[paper.details_source ?? "pdf"] ?? SOURCES.pdf} Check a reference before you submit it.
        </span>
        <button type="button" className="button small" onClick={onEdit}>
          <Pencil /> Edit details
        </button>
      </p>
    </div>
  );
}

/** The ways to copy a selected passage, each with one click. */
export function SelectionCite({
  paper,
  quote,
  locator,
  printed,
  onChangeStyle,
  onDone,
}: {
  paper: Paper;
  quote: string;
  locator: Locator;
  /** Whether the page number is the one printed on the page, or the page of the PDF file. */
  printed: boolean;
  onChangeStyle: () => void;
  onDone: () => void;
}) {
  const prefs = useCitePrefs();
  const { format, error } = useFormatter(prefs.style);
  const [copied, copy] = useCopy();
  const style = findStyle(prefs.style);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), [format]);
  // Close a moment after a copy, so the "Copied" mark is seen.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(onDone, 700);
    return () => clearTimeout(timer);
  }, [copied, onDone]);

  const worded = useFormatter(wordedStyle(prefs.style)).format;
  let citation = "";
  let cited: { text: string; html?: string } = { text: "" };
  try {
    citation = format ? format.inText(paper, prefs.style, locator) : "";
    if (worded) cited = citedQuote(worded, paper, prefs.style, quote, locator);
  } catch {
    // These details can't be formatted, so what needs them stays off.
  }
  const latex = latexCite(prefs.command, citeKey(paper), locator);
  const text = quote.replace(/\s+/g, " ").trim();
  const items: Array<{ key: string; label: string; value: string; html?: string }> = [
    { key: "quote", label: "Copy with citation", value: cited.text, html: cited.html },
    { key: "text", label: "Copy text", value: text },
    { key: "page", label: "Copy citation with page", value: citation },
    { key: "latex", label: "Copy LaTeX citation with page", value: latex },
  ];
  return (
    <div className="selectionCite" role="menu" aria-label="Cite this passage">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {items.map((item, index) => (
        <button
          key={item.key}
          ref={index === 0 ? first : undefined}
          type="button"
          role="menuitem"
          className="menuItem"
          disabled={!item.value}
          onClick={() => copy(item.key, item.value, item.html)}
        >
          {copied === item.key ? <Check /> : <Copy />}
          <span className="menuText">
            <span>{copied === item.key ? "Copied" : item.label}</span>
            <span className="menuHint">{item.value || "Formatting…"}</span>
          </span>
        </button>
      ))}
      <p className="selectionCiteFoot">
        <span>
          {style.label}, \{prefs.command}. {printed ? `Page ${locator.value} as printed.` : `Page ${locator.value} of the PDF.`}
        </span>
        <button type="button" className="textButton" onClick={onChangeStyle}>
          Change
        </button>
      </p>
    </div>
  );
}
