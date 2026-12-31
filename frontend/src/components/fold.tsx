"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { ChevronDown } from "./icons";

interface Folds {
  /** Whether each fold the reader has touched is open, by id. */
  states: Record<string, boolean>;
  setOpen: (ids: string[], open: boolean) => void;
}
const FoldsContext = createContext<Folds>({ states: {}, setOpen: () => undefined });

/** Remembers which folds are open while a paper is on screen, so another tab or a hidden panel does
 * not close them. Every paper opens with its folds closed, but for the ones in `start`: the one
 * asked for, or those that were open when the app was closed. */
export function FoldsProvider({
  start,
  onChange,
  children,
}: {
  start?: Record<string, boolean>;
  onChange?: (states: Record<string, boolean>) => void;
  children: React.ReactNode;
}) {
  const [states, setStates] = useState<Record<string, boolean>>(start ?? {});
  useEffect(() => onChange?.(states), [onChange, states]);
  const setOpen = useCallback((ids: string[], open: boolean) => {
    setStates((now) => (ids.every((id) => now[id] === open) ? now : { ...now, ...Object.fromEntries(ids.map((id) => [id, open])) }));
  }, []);
  const folds = useMemo(() => ({ states, setOpen }), [states, setOpen]);
  return <FoldsContext.Provider value={folds}>{children}</FoldsContext.Provider>;
}

/** Opens folds from elsewhere, for example once what they hold has just been written. */
export function useOpenFolds(): (...ids: string[]) => void {
  const { setOpen } = useContext(FoldsContext);
  return useCallback((...ids: string[]) => setOpen(ids, true), [setOpen]);
}

/** A section that opens and closes, with an arrow on its heading. Closed unless told otherwise. */
export function Fold({
  id,
  title,
  count,
  aside,
  plain = false,
  defaultOpen = false,
  lazy = false,
  children,
}: {
  /** Names the fold among all of a paper's folds. */
  id: string;
  title: string;
  /** How many things are inside, shown beside the title. */
  count?: number;
  aside?: React.ReactNode;
  /** Without a border, for a part of another fold. */
  plain?: boolean;
  defaultOpen?: boolean;
  /** Leave the contents out until the fold is first opened (for parts that are costly to load). */
  lazy?: boolean;
  children: React.ReactNode;
}) {
  const { states, setOpen } = useContext(FoldsContext);
  const open = states[id] ?? defaultOpen;
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return (
    <details className={plain ? "fold plain" : "fold"} open={open} onToggle={(event) => setOpen([id], event.currentTarget.open)}>
      <summary>
        <h3 className="foldTitle">
          {title}{" "}
          {!!count && <span className="foldCount">{count}</span>}
        </h3>
        {aside}
        <ChevronDown className="foldChevron" />
      </summary>
      <div className="foldBody">{(!lazy || opened) && children}</div>
    </details>
  );
}
