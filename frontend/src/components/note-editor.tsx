"use client";

import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { client, type ConnectedPassage } from "@/lib/api";
import { pageLocator } from "@/lib/citation";
import { loadFormatter } from "@/lib/citation-engine";
import { useCitePrefs } from "@/lib/cite-prefs";
import { isComposing } from "@/lib/composing";
import { laterComponent } from "@/lib/later";
import { claimAt, insertCitation, type NoteClaim } from "@/lib/note-sources";
import { usePaperTitles } from "@/lib/paper-titles";
import { openWikiQuery, wikiCitation } from "@/lib/wikilinks";

import { ListIcon, QuoteIcon } from "./icons";

const EquationBuilder = laterComponent(() => import("./equation-builder").then((code) => code.EquationBuilder));
const SourceFinder = laterComponent(() => import("./source-finder").then((code) => code.SourceFinder));

/** The folder of what is being noted on, whose research a source is looked for in. */
export const NotedIn = createContext<string | null>(null);

interface NoteEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  label: string;
  /** Whether a sentence can be given a source. Not in what is only written for the AI. */
  sources?: boolean;
}

/** A Markdown textarea that suggests paper titles after typing [[ . */
export function NoteEditor({
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
  rows = 3,
  autoFocus,
  label,
  sources = true,
}: NoteEditorProps) {
  const papers = usePaperTitles();
  const folderId = useContext(NotedIn);
  const prefs = useCitePrefs();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [equationAt, setEquationAt] = useState<[number, number] | null>(null);
  /** The sentence a source is looked for, as it was asked and as it stands now. */
  const [sought, setSought] = useState<{ asked: string; claim: NoteClaim } | null>(null);
  const [nothingToSource, setNothingToSource] = useState(false);
  const listId = useId();
  // Where the caret goes once a toolbar edit reaches the textarea. Applied after the new value
  // renders, so typing straight after Ctrl+B lands between the markers.
  const pendingSelection = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    const area = ref.current;
    const range = pendingSelection.current;
    if (!area || !range) return;
    pendingSelection.current = null;
    area.focus();
    area.setSelectionRange(range[0], range[1]);
  }, [value]);
  const query = openWikiQuery(value, caret);

  // When editing an existing note, start typing at its end rather than its start.
  useEffect(() => {
    if (!autoFocus || !ref.current) return;
    const end = ref.current.value.length;
    ref.current.setSelectionRange(end, end);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const suggestions = useMemo(() => {
    if (query === null) return [];
    const needle = query.trim().toLowerCase();
    return papers.filter((p) => p.title.toLowerCase().includes(needle)).slice(0, 6);
  }, [papers, query]);

  function choose(title: string) {
    const start = value.slice(0, caret).lastIndexOf("[[");
    const next = `${value.slice(0, start)}[[${title}]]${value.slice(caret)}`;
    onChange(next);
    const position = start + title.length + 4;
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  }

  function insertEquation(markdown: string) {
    if (!equationAt) return;
    const [start, end] = equationAt;
    const next = `${value.slice(0, start)}${markdown}${value.slice(end)}`;
    onChange(next);
    const position = start + markdown.length;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  }

  /** Bold or italic around the selection (or an empty pair at the caret), Markdown style. */
  function wrap(mark: string) {
    const area = ref.current;
    if (!area) return;
    const { selectionStart: start, selectionEnd: end } = area;
    const picked = value.slice(start, end);
    const next = `${value.slice(0, start)}${mark}${picked}${mark}${value.slice(end)}`;
    pendingSelection.current = [start + mark.length, end + mark.length];
    setCaret(end + mark.length);
    onChange(next);
  }

  /** Turn the selected lines (or the caret's line) into a bulleted list, or back. */
  function bullets() {
    const area = ref.current;
    if (!area) return;
    const lineStart = value.lastIndexOf("\n", area.selectionStart - 1) + 1;
    const nextBreak = value.indexOf("\n", area.selectionEnd);
    const lineEnd = nextBreak === -1 ? value.length : nextBreak;
    const lines = value.slice(lineStart, lineEnd).split("\n");
    const listed = lines.every((line) => line.startsWith("- "));
    const changed = lines.map((line) => (listed ? line.slice(2) : `- ${line}`)).join("\n");
    const position = lineStart + changed.length;
    pendingSelection.current = [position, position];
    setCaret(position);
    onChange(value.slice(0, lineStart) + changed + value.slice(lineEnd));
  }

  function openEquation() {
    const area = ref.current;
    setEquationAt(area ? [area.selectionStart, area.selectionEnd] : [value.length, value.length]);
  }

  function findSource() {
    const area = ref.current;
    const claim = area && claimAt(value, area.selectionStart, area.selectionEnd);
    setNothingToSource(!claim);
    setSought(claim ? { asked: claim.text, claim } : null);
  }

  async function cite(passage: ConnectedPassage) {
    const [paper, format] = await Promise.all([client.paper(passage.paper_id), loadFormatter(prefs.style)]);
    const page = passage.page_number;
    const locator = page ? pageLocator([page, passage.page_end ?? page], { pageRange: paper.page_range, pageCount: paper.page_count }) : null;
    const styled = format.inText(paper, prefs.style, locator);
    // A number means nothing in a note, and a footnote style writes out the whole reference.
    const citation = /^\(\D/.test(styled) ? styled : format.inText(paper, "apa", locator);
    // What was written while it was fetched stays.
    const now = latest.current;
    if (!now.sought) return;
    const next = insertCitation(now.value, now.sought.claim, wikiCitation(paper, page, citation));
    onChange(next.value);
    setSought({ ...now.sought, claim: next.claim });
  }
  const latest = useRef({ value, sought });
  useEffect(() => {
    latest.current = { value, sought };
  });

  // Selected "$...$" text opens in the builder so it can be edited.
  const selectedMath = (() => {
    if (!equationAt) return "";
    const picked = value.slice(equationAt[0], equationAt[1]).trim();
    const match = /^\$\$?([\s\S]*?)\$?\$$/.exec(picked);
    return match ? match[1].trim() : "";
  })();

  return (
    <div className="noteEditor">
      <textarea
        ref={ref}
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={suggestions.length ? listId : undefined}
        value={value}
        rows={rows}
        autoFocus={autoFocus}
        placeholder={placeholder ?? "Write in Markdown. Type [[ to link a paper."}
        onChange={(event) => {
          onChange(event.target.value);
          setNothingToSource(false);
          setCaret(event.target.selectionStart);
          setActive(0);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (isComposing(event)) return;
          if (suggestions.length) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((current) => (current + step + suggestions.length) % suggestions.length);
              return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              choose(suggestions[active].title);
              return;
            }
          }
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && (event.key === "b" || event.key === "i")) {
            event.preventDefault();
            wrap(event.key === "b" ? "**" : "_");
            return;
          }
          if (event.key.toLowerCase() === "e" && (event.metaKey || event.ctrlKey) && event.shiftKey) {
            event.preventDefault();
            openEquation();
            return;
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && onSubmit) {
            event.preventDefault();
            onSubmit();
          }
          if (event.key === "Escape" && onCancel) {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="editorTools" role="toolbar" aria-label="Formatting">
        <button
          type="button"
          className="toolButton icon"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => wrap("**")}
          aria-label="Bold"
          title="Bold (Ctrl+B)"
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className="toolButton icon"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => wrap("_")}
          aria-label="Italic"
          title="Italic (Ctrl+I)"
        >
          <em>I</em>
        </button>
        <button
          type="button"
          className="toolButton icon"
          onMouseDown={(event) => event.preventDefault()}
          onClick={bullets}
          aria-label="Bulleted list"
          title="Bulleted list"
        >
          <ListIcon />
        </button>
        <span className="toolDivider" aria-hidden />
        <button
          type="button"
          className="toolButton"
          onMouseDown={(event) => event.preventDefault()}
          onClick={openEquation}
          aria-label="Equation"
          title="Insert an equation (Ctrl+Shift+E)"
        >
          <span aria-hidden="true" className="sigma">
            ∑
          </span>
          <span className="toolLabel">Equation</span>
        </button>
        {sources && (
          <button
            type="button"
            className="toolButton"
            onMouseDown={(event) => event.preventDefault()}
            onClick={findSource}
            title="Find a passage in your papers to cite for the sentence you select, or the one you are in"
          >
            <QuoteIcon /> Find a source
          </button>
        )}
      </div>
      {nothingToSource && (
        <p className="hint" role="status">
          Write a sentence first, or select one, then look for its source.
        </p>
      )}
      {sought && <SourceFinder key={sought.asked} claim={sought.asked} folderId={folderId} onCite={cite} onClose={() => setSought(null)} />}
      {equationAt && (
        <EquationBuilder
          initial={selectedMath}
          onInsert={insertEquation}
          onClose={() => {
            setEquationAt(null);
            requestAnimationFrame(() => ref.current?.focus());
          }}
        />
      )}
      {suggestions.length > 0 && (
        <ul className="linkSuggestions" id={listId} role="listbox" aria-label="Link to a paper">
          {suggestions.map((paper, index) => (
            <li key={paper.id} role="option" aria-selected={index === active}>
              <button
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(paper.title);
                }}
              >
                {paper.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
