import { useSyncExternalStore } from "react";

import { keep } from "./durable";

/**
 * The notebooks and papers that are open, in one row of tabs over both. They are kept in this
 * browser, to be there again next time. A notebook goes by its id and a paper by `paperTab(id)`.
 */
export interface OpenTabs {
  tabs: string[];
  /** The order they were last used in, the latest at the end. */
  recent: string[];
}

/** The notebook page, with one or two of the notebooks in view. Which ones is in its address. */
export interface OpenNotebooks extends OpenTabs {
  first: string;
  second: string | null;
  /** The one in use, of those in view. */
  active: string;
}

const PAPER = "paper:";
export const paperTab = (paperId: string) => PAPER + paperId;
/** The paper that a tab is for, or null when it is a notebook's. */
export const paperIn = (tab: string): string | null => (tab.startsWith(PAPER) ? tab.slice(PAPER.length) : null);

export type Side = "left" | "right";

/** More tabs than this can't be told apart: the one not used for longest gives way. */
export const MOST_TABS = 12;
/** Notebooks out of view that stay ready, with what can be undone in them. */
const MOST_READY = 4;

export const inView = ({ first, second }: Pick<OpenNotebooks, "first" | "second">) => (second ? [first, second] : [first]);

const without = (list: string[], id: string) => list.filter((each) => each !== id);

function withTab(tabs: string[], id: string, after: string): string[] {
  if (tabs.includes(id)) return tabs;
  const at = tabs.indexOf(after) + 1 || tabs.length;
  return [...tabs.slice(0, at), id, ...tabs.slice(at)];
}

/** Gives everything in view a tab, and makes one of them the last one used. */
export function withUse(open: OpenTabs, active: string, view = [active], after = open.recent.at(-1) ?? ""): OpenTabs {
  let tabs = view.reduce((all, id) => withTab(all, id, after), open.tabs);
  const recent = [...open.recent.filter((id) => tabs.includes(id) && id !== active), active];
  while (tabs.length > MOST_TABS) {
    const spare = tabs.filter((id) => !view.includes(id));
    if (!spare.length) break;
    const age = (id: string) => recent.indexOf(id);
    tabs = without(tabs, spare.reduce((oldest, id) => (age(id) < age(oldest) ? id : oldest)));
  }
  return { tabs, recent: recent.filter((id) => tabs.includes(id)) };
}

const using = (open: OpenNotebooks, active: string): OpenNotebooks => ({ ...open, ...withUse(open, active, inView(open), open.active), active });

/** What is open on arriving at a page: its notebooks, and the tabs from before. */
export function arriveAt(kept: OpenTabs, first: string, second: string | null): OpenNotebooks {
  const active = second && kept.recent.at(-1) === second ? second : first;
  return using({ ...kept, first, second, active }, active);
}

/** Shows a notebook where the one in use is, or goes to it when it is in view. */
export function openHere(open: OpenNotebooks, id: string, at = open.active): OpenNotebooks {
  if (inView(open).includes(id)) return using(open, id);
  return using(at === open.second ? { ...open, second: id } : { ...open, first: id }, id);
}

/** Shows a notebook beside the one in use. */
export function openBeside(open: OpenNotebooks, id: string): OpenNotebooks {
  if (inView(open).includes(id)) return using(open, id);
  return using(open.second && open.active === open.second ? { ...open, first: id } : { ...open, second: id }, id);
}

/** Puts a notebook on one side. The one that was in view goes to the other side, if that was free. */
export function openOn(open: OpenNotebooks, id: string, side: Side): OpenNotebooks {
  const { first, second } = open;
  if (second) {
    const other = side === "left" ? second : first;
    // It was on the other side: they change places.
    const stays = other === id ? (side === "left" ? first : second) : other;
    return using({ ...open, first: side === "left" ? id : stays, second: side === "left" ? stays : id }, id);
  }
  const stays = first === id ? open.recent.findLast((each) => each !== id && !paperIn(each)) : first;
  if (!stays) return open;
  return using({ ...open, first: side === "left" ? id : stays, second: side === "left" ? stays : id }, id);
}

/** Takes one of two out of view. Its tab stays. */
export function closeSide(open: OpenNotebooks, id: string): OpenNotebooks {
  if (!open.second) return open;
  const rest = id === open.first ? open.second : open.first;
  return using({ ...open, first: rest, second: null }, rest);
}

/** Closes a tab, and says which one to go to if it was the one in view: the last one used before. */
export function withoutTab({ tabs, recent }: OpenTabs, id: string): OpenTabs & { next: string | null } {
  const rest = { tabs: without(tabs, id), recent: without(recent, id) };
  return { ...rest, next: rest.recent.at(-1) ?? rest.tabs[tabs.indexOf(id)] ?? rest.tabs.at(-1) ?? null };
}

/** Closes a tab on the notebook page. Null when no notebook is to take its place. */
export function closeTab(open: OpenNotebooks, id: string): OpenNotebooks | null {
  const { next, ...rest } = withoutTab(open, id);
  if (!inView(open).includes(id)) return { ...open, ...rest };
  if (open.second) return closeSide({ ...open, ...rest }, id);
  return next && !paperIn(next) ? using({ ...open, ...rest, first: next, active: next }, next) : null;
}

/** Moves a tab to where another one is. */
export function moveTab(tabs: string[], id: string, to: string): string[] {
  const at = tabs.indexOf(to);
  if (id === to || at < 0 || !tabs.includes(id)) return tabs;
  const rest = without(tabs, id);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/**
 * The notebooks to keep ready: those in view and some others, for a tab to open at once and with its
 * undo. Nothing changes place in the list, as moving an element on a page loses its scroll.
 */
export function keepReady(ready: string[], view: string[], tabs: string[]): string[] {
  let next = [...ready.filter((id) => tabs.includes(id) || view.includes(id)), ...view.filter((id) => !ready.includes(id))];
  while (next.length > MOST_READY) next = without(next, next.find((id) => !view.includes(id))!);
  return next.length === ready.length && next.every((id, at) => id === ready[at]) ? ready : next;
}

/** For the quick switcher: what was used last first, so that Enter goes back and forth between two. */
export function inOrderOfUse<T extends { id: string }>(all: T[], { recent }: OpenTabs): T[] {
  const age = new Map(recent.map((id, at) => [id, at]));
  const now = recent.at(-1);
  const rank = (id: string) => (id === now ? -2 : (age.get(id) ?? -1));
  return [...all].sort((a, b) => rank(b.id) - rank(a.id));
}

const KEY = "intuitread.notebooks.open";
const NOTHING: OpenTabs = { tabs: [], recent: [] };
let now: OpenTabs | null = null;
const listeners = new Set<() => void>();

export function openTabs(): OpenTabs {
  if (now || typeof window === "undefined") return now ?? NOTHING;
  const ids = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : []);
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { tabs?: unknown; recent?: unknown } | null;
    now = { tabs: ids(saved?.tabs), recent: ids(saved?.recent) };
  } catch {
    now = NOTHING;
  }
  return now;
}

export function keepTabs({ tabs, recent }: OpenTabs): void {
  now = { tabs, recent };
  keep(KEY, { tabs, recent, at: Date.now() });
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useOpenTabs = (): OpenTabs => useSyncExternalStore(subscribe, openTabs, () => NOTHING);
