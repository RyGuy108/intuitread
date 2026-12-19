"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { usePaperTitles } from "@/lib/paper-titles";
import { openWikiQuery } from "@/lib/wikilinks";

import { EquationBuilder } from "./equation-builder";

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
  const [equationAt, setEquationAt] = useState<[number, number] | null>(null);
  const listId = useId();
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

  function openEquation() {
    const area = ref.current;
    setEquationAt(area ? [area.selectionStart, area.selectionEnd] : [value.length, value.length]);
  }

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
      <div className="editorTools">
        <button
          type="button"
          className="toolButton"
          onMouseDown={(event) => event.preventDefault()}
          onClick={openEquation}
          title="Insert an equation (Ctrl+Shift+E)"
        >
          <span aria-hidden="true" className="sigma">
            ∑
          </span>
          Equation
        </button>
      </div>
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
