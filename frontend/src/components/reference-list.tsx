"use client";

import { useMemo } from "react";

import { useCitePrefs } from "@/lib/cite-prefs";
import { inListOrder, missingDetails, withUniqueKeys, type CitablePaper } from "@/lib/citation";
import type { Formatter, ListEntry } from "@/lib/citation-engine";
import { referencesCsv } from "@/lib/reference-list";
import { fileName, saveFile } from "@/lib/save-file";

import { DialectSelect, StyleSelect, useCopy, useFormatter } from "./cite-tools";
import { Check, ChevronDown, Copy, Download, Pencil } from "./icons";
import { Menu } from "./menu";

export type ListedPaper = CitablePaper & { id: string; created_at: string };

/** The list as the style writes it. When one paper's details break the style, the rest are still
 * written, one at a time. */
function entries<T extends ListedPaper>(format: Formatter, papers: T[], style: string): Array<ListEntry<T> & { failed?: boolean }> {
  try {
    return format.list(papers, style);
  } catch {
    return papers.map((paper) => {
      try {
        return { paper, label: "", ...format.reference(paper, style) };
      } catch {
        return { paper, label: "", text: paper.title, html: "", failed: true };
      }
    });
  }
}

/** Papers as one reference list, to copy or download in the style the reader cites in. */
export function ReferenceList<T extends ListedPaper>({
  name,
  papers,
  shown = papers,
  inOrder = false,
  onEdit,
}: {
  /** What the downloaded files are called. */
  name: string;
  papers: T[];
  /** Those to list. A key does not depend on which of the papers they are. */
  shown?: T[];
  /** Keep the papers in the order given, where the style has no order of its own. */
  inOrder?: boolean;
  /** Left out for a reader who cannot correct the details. */
  onEdit?: (id: string) => void;
}) {
  const prefs = useCitePrefs();
  const { format, error } = useFormatter(prefs.style);
  const [copied, copy] = useCopy();

  const list = useMemo(() => {
    if (!format) return [];
    const wanted = new Set(shown.map((paper) => paper.id));
    const keyed = withUniqueKeys(papers).filter((paper) => wanted.has(paper.id));
    const found = entries(format, inOrder ? keyed : inListOrder(keyed), prefs.style);
    return found.map((entry) => ({ ...entry, missing: missingDetails(entry.paper) }));
  }, [format, papers, shown, inOrder, prefs.style]);

  if (error)
    return (
      <p className="error referenceError" role="alert">
        {error}
      </p>
    );
  if (!format)
    return (
      <p className="emptyState small" role="status">
        Formatting the references…
      </p>
    );

  const text = list.map(({ label, text }) => (label ? `${label} ${text}` : text)).join("\n\n");
  // By itself, an entry whose authors a dash stands for ("———. 2021.") needs their names.
  const copyOne = (paper: T, text: string, html: string) => {
    const whole = /^[—–―_]/.test(text) ? format.reference(paper, prefs.style) : { text, html };
    copy(paper.id, whole.text, whole.html);
  };
  const inFile = list.map(({ paper }) => paper);
  const unfinished = list.filter(({ missing, failed }) => missing.length || failed).length;
  return (
    <div className="teamReferences">
      <div className="referenceTools">
        <StyleSelect />
        <button
          type="button"
          className="button"
          onClick={() => copy("list", text, list.map(({ label, text, html }) => `<p>${label ? `${label} ` : ""}${html || text}</p>`).join(""))}
        >
          {copied === "list" ? <Check /> : <Copy />} {copied === "list" ? "Copied" : "Copy list"}
        </button>
        <span className="headerSpacer" />
        <DialectSelect />
        <button
          type="button"
          className="button"
          title="One file with an entry for each paper, for LaTeX"
          onClick={() => saveFile(fileName(name, "bib"), `${inFile.map((paper) => format.bibtex(paper, prefs.dialect)).join("\n\n")}\n`)}
        >
          <Download /> .bib
        </button>
        <Menu
          label="More file types"
          align="end"
          button={
            <>
              More <ChevronDown />
            </>
          }
          items={[
            {
              label: "RIS",
              hint: "For Zotero, EndNote or Mendeley",
              onSelect: () => saveFile(fileName(name, "ris"), inFile.map((paper) => format.ris(paper)).join("\n")),
            },
            { label: "Text", hint: "The list as it is shown here", onSelect: () => saveFile(fileName(name, "txt"), `${text}\n`) },
            { label: "CSV", hint: "A table of the details, for a spreadsheet", onSelect: () => saveFile(fileName(name, "csv"), referencesCsv(inFile), "text/csv") },
          ]}
        />
      </div>
      {unfinished > 0 && (
        <p className="referenceNote" role="status">
          {unfinished === 1 ? "1 reference is" : `${unfinished} references are`} missing details, marked below.
          {onEdit && " Edit them before you use the list."}
        </p>
      )}
      <ol className={list.some(({ label }) => label) ? "referenceEntries numbered" : "referenceEntries"}>
        {list.map(({ paper, label, text, html, missing, failed }) => (
          <li key={paper.id}>
            {label && <span className="referenceNumber">{label}</span>}
            {html ? <p dangerouslySetInnerHTML={{ __html: html }} /> : <p>{text}</p>}
            <div className="referenceFoot">
              <code title="Its key in the .bib file">{paper.cite_key}</code>
              {(missing.length > 0 || failed) && (
                <span className="missing">{missing.length ? `Missing: ${missing.join(", ")}` : "These details could not be formatted"}</span>
              )}
              <span className="headerSpacer" />
              {!failed && (
                <button type="button" className="textButton" onClick={() => copyOne(paper, text, html)}>
                  {copied === paper.id ? "Copied" : "Copy"}
                </button>
              )}
              {onEdit && (
                <button type="button" className="textButton" aria-label={`Edit details of ${paper.title}`} onClick={() => onEdit(paper.id)}>
                  <Pencil /> Edit
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
