"use client";

import { useMemo, useState } from "react";

import { client, type TeamFolder, type TeamPaper } from "@/lib/api";
import { useCitePrefs } from "@/lib/cite-prefs";
import { inListOrder, missingDetails, STYLES, withUniqueKeys } from "@/lib/citation";
import { fileName, saveFile } from "@/lib/save-file";

import { DialectSelect, StyleSelect, useCopy, useFormatter } from "./cite-tools";
import { Check, Copy, Download, Pencil } from "./icons";
import { PaperDetailsDialog } from "./paper-details";

/** A team folder as one reference list, the same for everyone in the team. */
export function TeamReferences({
  folder,
  papers,
  shown,
  onCorrected,
}: {
  folder: TeamFolder;
  /** All of the folder's papers: a key does not depend on what is searched for. */
  papers: TeamPaper[];
  shown: TeamPaper[];
  onCorrected: (paper: TeamPaper) => void;
}) {
  const prefs = useCitePrefs();
  const { format, error } = useFormatter(prefs.style);
  const [copied, copy] = useCopy();
  const [editing, setEditing] = useState<TeamPaper | null>(null);
  const numeric = STYLES.find((style) => style.id === prefs.style)?.numeric;

  const list = useMemo(() => {
    if (!format) return [];
    const wanted = new Set(shown.map((paper) => paper.id));
    return inListOrder(withUniqueKeys(papers))
      .filter((paper) => wanted.has(paper.id))
      .map((paper) => {
        try {
          return { paper, reference: format.reference(paper, prefs.style) };
        } catch {
          return { paper, reference: null };
        }
      });
  }, [format, papers, shown, prefs.style]);

  function copyList() {
    const lines = list.flatMap(({ reference }) => (reference ? [reference] : []));
    const number = (index: number) => (numeric ? `[${index + 1}] ` : "");
    copy(
      "list",
      lines.map((line, index) => number(index) + line.text).join("\n\n"),
      lines.map((line, index) => `<p>${number(index)}${line.html}</p>`).join(""),
    );
  }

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
  return (
    <div className="teamReferences">
      <div className="referenceTools">
        <StyleSelect />
        <button type="button" className="button" onClick={copyList}>
          {copied === "list" ? <Check /> : <Copy />} {copied === "list" ? "Copied" : "Copy list"}
        </button>
        <span className="headerSpacer" />
        <DialectSelect />
        <button
          type="button"
          className="button"
          title="One file with an entry for each paper, for LaTeX"
          onClick={() => saveFile(fileName(folder.name, "bib"), `${list.map(({ paper }) => format.bibtex(paper, prefs.dialect)).join("\n\n")}\n`)}
        >
          <Download /> .bib
        </button>
        <button
          type="button"
          className="button"
          title="For Zotero, EndNote or Mendeley"
          onClick={() => saveFile(fileName(folder.name, "ris"), list.map(({ paper }) => format.ris(paper)).join("\n"))}
        >
          <Download /> .ris
        </button>
      </div>
      <ol className={numeric ? "referenceEntries numbered" : "referenceEntries"}>
        {list.map(({ paper, reference }) => {
          const missing = missingDetails(paper);
          return (
            <li key={paper.id}>
              {reference ? <p dangerouslySetInnerHTML={{ __html: reference.html }} /> : <p>{paper.title}</p>}
              <div className="referenceFoot">
                <code title="Its key in the .bib file">{paper.cite_key}</code>
                {(missing.length > 0 || !reference) && (
                  <span className="missing">{missing.length ? `Missing: ${missing.join(", ")}` : "These details could not be formatted"}</span>
                )}
                <span className="headerSpacer" />
                {reference && (
                  <button type="button" className="textButton" onClick={() => copy(paper.id, reference.text, reference.html)}>
                    {copied === paper.id ? "Copied" : "Copy"}
                  </button>
                )}
                {folder.can_edit && (
                  <button
                    type="button"
                    className="textButton"
                    aria-label={`Edit details of ${paper.title}`}
                    onClick={() => setEditing(papers.find((own) => own.id === paper.id) ?? null)}
                  >
                    <Pencil /> Edit
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {editing && (
        <PaperDetailsDialog
          paper={editing}
          note="A correction reaches everyone in the team. A detail that someone has changed on their own copy stays as they have it."
          onLookUp={(query) => client.lookupTeamPaper(editing.id, query)}
          onSave={async (details) => {
            onCorrected(await client.updateTeamPaper(editing.id, details));
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
