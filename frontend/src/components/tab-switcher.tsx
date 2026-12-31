"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { paperIn } from "@/lib/notebook-tabs";

import { Dialog } from "./dialog";
import { DocIcon, NotebookIcon, Plus } from "./icons";
import { MathText } from "./math-text";

/** A notebook or a paper to go to. */
export interface Entry {
  /** The name of its tab. */
  id: string;
  title: string;
  /** The folder of a notebook, or who wrote the paper. */
  detail: string;
}

/** More than this is not read through: another word finds it sooner. */
const MOST = 50;

/** Going to a notebook or paper by typing a part of its name, or starting a notebook with that name. */
export function TabSwitcher({
  entries,
  loading,
  beside,
  onOpen,
  onNew,
  onClose,
}: {
  /** In the order to offer them in. */
  entries: Entry[];
  /** The notebooks are not known yet, so what is typed may be the name of one. */
  loading: boolean;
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
    const typed = words.join(" ");
    // The whole name comes first, then a name with what was typed in it; the order stays otherwise.
    const rank = (title: string) => (title.trim() === typed ? 0 : title.startsWith(typed) ? 1 : title.includes(typed) ? 2 : 3);
    return entries
      .map((entry) => ({ entry, title: entry.title.toLowerCase() }))
      .filter(({ entry, title }) => words.every((word) => title.includes(word) || entry.detail.toLowerCase().includes(word)))
      .sort((a, b) => rank(a.title) - rank(b.title))
      .slice(0, MOST)
      .map(({ entry }) => entry);
  }, [entries, q]);
  const chosen = Math.min(at, found.length);
  const title = q.trim();
  useEffect(() => {
    list.current?.children[chosen]?.scrollIntoView({ block: "nearest" });
  }, [chosen]);

  function choose(index: number, asBeside: boolean) {
    const entry = found[index];
    if (!entry && loading) return;
    onClose();
    if (entry) onOpen(entry.id, beside || asBeside);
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
    <Dialog title={beside ? "Open beside this" : "Go to a notebook or paper"} className="tabSwitcher" onClose={onClose}>
      <input
        autoFocus
        type="text"
        role="combobox"
        aria-label="Name"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={`${id}-${chosen}`}
        placeholder="Type a part of the name, or an author"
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
      <ul ref={list} id={id} role="listbox" aria-label="Notebooks and papers">
        {found.map((each, index) => (
          <li key={each.id} {...option(index)}>
            {paperIn(each.id) ? <DocIcon /> : <NotebookIcon />}
            <span>
              <MathText text={each.title} />
            </span>
            {each.detail && <span>{each.detail}</span>}
          </li>
        ))}
        <li {...{ ...option(found.length), "aria-disabled": loading || undefined }}>
          <Plus />
          <span>{loading ? "Loading your notebooks…" : title ? `New notebook “${title}”` : "New notebook"}</span>
        </li>
      </ul>
      {!beside && <p className="hint">Enter opens it. {commandKey()}+Enter opens it beside this.</p>}
    </Dialog>
  );
}

export const commandKey = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
