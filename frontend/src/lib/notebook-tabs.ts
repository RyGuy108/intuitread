import { keep } from "./durable";

/**
 * The notebooks that are open on the notebook page: tabs, of which one or two are in view. Which are
 * in view is in the address; the tabs are kept in this browser, to be there again next time.
 */
export interface OpenNotebooks {
  tabs: string[];
  /** The order they were last used in, the latest at the end. */
  recent: string[];
  first: string;
  second: string | null;
  /** The one in use, of those in view. */
  active: string;
}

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

/** Makes one of those in view the one in use, and gives everything in view a tab. */
function using(open: OpenNotebooks, active: string): OpenNotebooks {
  const view = inView(open);
  let tabs = view.reduce((all, id) => withTab(all, id, open.active), open.tabs);
  const recent = [...open.recent.filter((id) => tabs.includes(id) && id !== active), active];
  while (tabs.length > MOST_TABS) {
    const spare = tabs.filter((id) => !view.includes(id));
    if (!spare.length) break;
    const age = (id: string) => recent.indexOf(id);
    tabs = without(tabs, spare.reduce((oldest, id) => (age(id) < age(oldest) ? id : oldest)));
  }
  return { ...open, tabs, recent: recent.filter((id) => tabs.includes(id)), active };
}

/** What is open on arriving at a page: its notebooks, and the tabs from before. */
export function arriveAt(kept: Pick<OpenNotebooks, "tabs" | "recent">, first: string, second: string | null): OpenNotebooks {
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
  const stays = first === id ? open.recent.findLast((each) => each !== id) : first;
  if (!stays) return open;
  return using({ ...open, first: side === "left" ? id : stays, second: side === "left" ? stays : id }, id);
}

/** Takes one of two out of view. Its tab stays. */
export function closeSide(open: OpenNotebooks, id: string): OpenNotebooks {
  if (!open.second) return open;
  const rest = id === open.first ? open.second : open.first;
  return using({ ...open, first: rest, second: null }, rest);
}

/** Closes a tab. Null when it was the last one. */
export function closeTab(open: OpenNotebooks, id: string): OpenNotebooks | null {
  const tabs = without(open.tabs, id);
  const recent = without(open.recent, id);
  if (!inView(open).includes(id)) return { ...open, tabs, recent };
  if (open.second) return closeSide({ ...open, tabs, recent }, id);
  const at = open.tabs.indexOf(id);
  const next = recent.at(-1) ?? tabs[at] ?? tabs.at(-1);
  return next ? using({ ...open, tabs, recent, first: next, active: next }, next) : null;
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
export function inOrderOfUse<T extends { id: string }>(all: T[], { recent, active }: Pick<OpenNotebooks, "recent" | "active">): T[] {
  const age = (id: string) => recent.lastIndexOf(id);
  return all.filter((each) => each.id !== active).sort((a, b) => age(b.id) - age(a.id));
}

const KEY = "intuitread.notebooks.open";

export function readTabs(): Pick<OpenNotebooks, "tabs" | "recent"> {
  const ids = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : []);
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { tabs?: unknown; recent?: unknown } | null;
    return { tabs: ids(saved?.tabs), recent: ids(saved?.recent) };
  } catch {
    return { tabs: [], recent: [] };
  }
}

export const keepTabs = ({ tabs, recent }: Pick<OpenNotebooks, "tabs" | "recent">) => keep(KEY, { tabs, recent, at: Date.now() });
