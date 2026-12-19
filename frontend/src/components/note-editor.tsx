"use client";

import { useId, useMemo, useRef, useState } from "react";

import { usePaperTitles } from "@/lib/paper-titles";
import { openWikiQuery } from "@/lib/wikilinks";

interface NoteEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  label: string;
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
}: NoteEditorProps) {
  const papers = usePaperTitles();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const listId = useId();
  const query = openWikiQuery(value, caret);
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
          setCaret(event.target.selectionStart);
          setActive(0);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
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
