"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import type { NotebookSummary } from "@/lib/api";

import { Dialog } from "./dialog";

/** Going to a notebook by typing a part of its name, or starting one with that name. */
export function NotebookSwitcher({
  notebooks,
  place,
  beside,
  onOpen,
  onNew,
  onClose,
}: {
  /** In the order to offer them in. */
  notebooks: NotebookSummary[];
  /** The folder of a notebook, in words. */
  place: (folderId: string | null) => string;
  /** Whether it was asked for beside the one in use. */
  beside: boolean;
  onOpen: (id: string, beside: boolean) => void;
  onNew: (title: string, beside: boolean) => void;
  onClose: () => void;
}) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return notebooks.filter((each) => {
      const text = `${each.title || "Untitled notebook"} ${place(each.folder_id)}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [notebooks, place, q]);
  const chosen = Math.min(at, found.length);
  const title = q.trim();
  useEffect(() => {
    list.current?.children[chosen]?.scrollIntoView({ block: "nearest" });
  }, [chosen]);

  function choose(index: number, asBeside: boolean) {
    onClose();
    const notebook = found[index];
    if (notebook) onOpen(notebook.id, beside || asBeside);
    else onNew(title, beside || asBeside);
  }
  const option = (index: number) => ({
    id: `${id}-${index}`,
    role: "option",
    "aria-selected": index === chosen,
    onMouseMove: () => index !== chosen && setAt(index),
    onClick: (event: React.MouseEvent) => choose(index, event.metaKey || event.ctrlKey),
  });
  return (
    <Dialog title={beside ? "Open a notebook beside this one" : "Go to a notebook"} className="nbSwitcher" onClose={onClose}>
      <input
        autoFocus
        type="text"
        role="combobox"
        aria-label="Notebook"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={`${id}-${chosen}`}
        placeholder="Type a part of its name"
        maxLength={300}
        value={q}
        onChange={(event) => {
          setQ(event.target.value);
          setAt(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (step) setAt((chosen + step + found.length + 1) % (found.length + 1));
          else if (event.key === "Enter") choose(chosen, event.metaKey || event.ctrlKey);
          else return;
          event.preventDefault();
        }}
      />
      <ul ref={list} id={id} role="listbox" aria-label="Notebooks">
        {found.map((each, index) => (
          <li key={each.id} {...option(index)}>
            <span>{each.title || "Untitled notebook"}</span>
            {place(each.folder_id) && <span>{place(each.folder_id)}</span>}
          </li>
        ))}
        <li {...option(found.length)}>
          <span>{title ? `New notebook “${title}”` : "New notebook"}</span>
        </li>
      </ul>
      {!beside && <p className="hint">Enter opens it. {commandKey()}+Enter opens it beside this one.</p>}
    </Dialog>
  );
}

export const commandKey = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
