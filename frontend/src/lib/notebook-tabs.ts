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

/** What is on screen: a paper or notebook, or two beside each other. Which ones is in the address. */
export interface OnScreen extends OpenTabs {
  first: string;
  second: string | null;
  /** The one in use, of those in view. */
  active: string;
}

const PAPER = "paper:";
export const paperTab = (paperId: string) => PAPER + paperId;
/** The paper that a tab is for, or null when it is a notebook's. */
export const paperIn = (tab: string): string | null => (tab.startsWith(PAPER) ? tab.slice(PAPER.length) : null);

/** Beside a paper, for as long as the reader has not chosen which notebook goes there. It has no tab. */
export const CHOOSE = "choose";

export type Side = "left" | "right";

/** With more tabs than this, the one not used for longest gives way. */
export const MOST_TABS = 40;
/** Notebooks out of view that stay ready, with what can be undone in them. */
const MOST_READY = 4;

export const inView = ({ first, second }: Pick<OnScreen, "first" | "second">) => (second ? [first, second] : [first]);

const without = (list: string[], id: string) => list.filter((each) => each !== id);

function withTab(tabs: string[], id: string, after: string): string[] {
  if (tabs.includes(id)) return tabs;
  const at = tabs.indexOf(after) + 1 || tabs.length;
  return [...tabs.slice(0, at), id, ...tabs.slice(at)];
}

/** Gives everything in view a tab, and makes one of them the last one used. */
export function withUse(open: OpenTabs, active: string, view = [active], after = open.recent.at(-1) ?? ""): OpenTabs {
  let tabs = view.filter((id) => id !== CHOOSE).reduce((all, id) => withTab(all, id, after), open.tabs);
  const recent = [...open.recent.filter((id) => id !== active), active];
  while (tabs.length > MOST_TABS) {
    const spare = tabs.filter((id) => !view.includes(id));
    if (!spare.length) break;
    const age = (id: string) => recent.indexOf(id);
    tabs = without(tabs, spare.reduce((oldest, id) => (age(id) < age(oldest) ? id : oldest)));
  }
  return { tabs, recent: recent.filter((id) => tabs.includes(id)) };
}

function using(open: OnScreen, active: string): OnScreen {
  const after = open.active === CHOOSE ? open.recent.at(-1) : open.active;
  return { ...open, ...withUse(open, active, inView(open), after), active };
}

/** What is open on arriving at an address: what it shows, and the tabs from before. */
export function arriveAt(kept: OpenTabs, first: string, second: string | null): OnScreen {
  const active = second && kept.recent.at(-1) === second ? second : first;
  return using({ ...kept, first, second, active }, active);
}

const otherSide = ({ first, second }: OnScreen, id: string) => (id === second ? first : second);
/** Two papers have no room beside each other. */
const clash = (one: string, other: string | null) => !!other && paperIn(one) !== null && paperIn(other) !== null;
/**
 * Puts one in the place of another that is in view, or of the paper that it has no room beside. A
 * notebook always goes where one is being chosen.
 */
function put(open: OnScreen, id: string, wanted: string): OnScreen {
  const at = !paperIn(id) && open.second && inView(open).includes(CHOOSE) ? CHOOSE : wanted;
  const other = otherSide(open, at);
  const out = clash(id, other) ? other : at;
  return out === open.second ? { ...open, second: id } : { ...open, first: id };
}

/** Shows one where the one in use is, or goes to it when it is in view. */
export function openHere(open: OnScreen, id: string, at = open.active): OnScreen {
  return using(inView(open).includes(id) ? open : put(open, id, at), id);
}

/** Shows one beside another, by default the one in use, which can stay the one in use. */
export function openBeside(open: OnScreen, id: string, to = open.active, stays = false): OnScreen {
  const { first, second } = open;
  const done = (next: OnScreen) => using(next, stays && inView(next).includes(to) ? to : id);
  if (inView(open).includes(id)) return done(open);
  if (second) return done(put(open, id, otherSide(open, to)!));
  if (clash(id, first)) return openHere(open, id);
  // A paper goes to the left of what is written about it.
  return done(paperIn(id) ? { ...open, first: id, second: first } : { ...open, second: id });
}

/** Puts one on a side. What was alone in view goes to the other side. */
export function openOn(open: OnScreen, id: string, side: Side): OnScreen {
  const { first, second } = open;
  // Already in view, it changes places with the other, or with what was used before it.
  const stays = second ? (first === id ? second : second === id ? first : side === "left" ? second : first) : first === id ? open.recent.findLast((each) => each !== id && !clash(id, each)) : first;
  if (!stays) return open;
  if (clash(id, stays)) return openHere(open, id, stays);
  return using({ ...open, first: side === "left" ? id : stays, second: side === "left" ? stays : id }, id);
}

/** Takes one of two out of view. Its tab stays. */
export function closeSide(open: OnScreen, id: string): OnScreen {
  const rest = otherSide(open, id);
  return rest ? using({ ...open, first: rest, second: null }, rest) : open;
}

/** Closes a tab, and says which one to go to if it was the one in view: the last one used before. */
export function withoutTab({ tabs, recent }: OpenTabs, id: string): OpenTabs & { next: string | null } {
  const rest = { tabs: without(tabs, id), recent: without(recent, id) };
  return { ...rest, next: rest.recent.at(-1) ?? rest.tabs[tabs.indexOf(id)] ?? rest.tabs.at(-1) ?? null };
}

/** Closes a tab. Null when nothing is left to take its place. */
export function closeTab(open: OnScreen, id: string): OnScreen | null {
  const { next, ...rest } = withoutTab(open, id);
  if (!inView(open).includes(id)) return { ...open, ...rest };
  if (open.second && otherSide(open, id) !== CHOOSE) return closeSide({ ...open, ...rest }, id);
  return next ? using({ ...open, ...rest, first: next, second: null, active: next }, next) : null;
}

/** Moves a tab to where another one is. */
export function moveTab(tabs: string[], id: string, to: string): string[] {
  const at = tabs.indexOf(to);
  if (id === to || at < 0 || !tabs.includes(id)) return tabs;
  const rest = without(tabs, id);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/**
 * What to keep on the page: all in view, and some other notebooks, for a tab to open at once and
 * with its undo. Nothing changes place in the list, as moving an element on a page loses its scroll.
 */
export function keepReady(ready: string[], view: string[], tabs: string[]): string[] {
  const spare = (id: string) => !view.includes(id);
  let next = [...ready.filter((id) => !spare(id) || (tabs.includes(id) && !paperIn(id))), ...view.filter((id) => !ready.includes(id))];
  while (next.length > MOST_READY && next.some(spare)) next = without(next, next.find(spare)!);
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
}
