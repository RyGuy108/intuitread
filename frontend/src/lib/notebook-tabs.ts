import { keep } from "./durable";

/**
 * The notebooks and papers that are open, in one row of tabs over both. They are kept in this
 * browser, to be there again next time. A notebook goes by its id and a paper by `paperTab(id)`.
 * Each research has its own row: all are kept together here, and `tabsOf` are those of one.
 */
export interface OpenTabs {
  tabs: string[];
  /** The order they were last used in, the latest at the end. */
  recent: string[];
  /** Those that belong side by side, left and right. Each tab is in one pair at most. */
  pairs: Pair[];
}
export type Pair = [left: string, right: string];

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

/** With more tabs than this, in all rows together, the one not used for longest gives way. */
export const MOST_TABS = 150;
/** Notebooks out of view that stay ready, with what can be undone in them. */
const MOST_READY = 4;

export const inView = ({ first, second }: Pick<OnScreen, "first" | "second">) => (second ? [first, second] : [first]);

/** Only those of one research. */
export const tabsOf = ({ tabs, recent, pairs }: OpenTabs, near: (id: string) => boolean): OpenTabs => ({
  tabs: tabs.filter(near),
  recent: recent.filter(near),
  pairs: pairs.filter((pair) => pair.every(near)),
});

const without = (list: string[], id: string) => list.filter((each) => each !== id);

export const pairOf = ({ pairs }: Pick<OpenTabs, "pairs">, id: string): Pair | undefined => pairs.find((pair) => pair.includes(id));

/** The row of tabs: each by itself, and a pair as one, where the first of the two is. */
export function tabGroups({ tabs, pairs }: Pick<OpenTabs, "tabs" | "pairs">): string[][] {
  const groups = tabs.map((id) => pairOf({ pairs }, id) ?? [id]);
  return groups.filter((group, at) => group.length === 1 || groups.indexOf(group) === at);
}

function withTab(tabs: string[], id: string, after: string): string[] {
  if (tabs.includes(id)) return tabs;
  const at = tabs.indexOf(after) + 1 || tabs.length;
  return [...tabs.slice(0, at), id, ...tabs.slice(at)];
}

/** Gives everything in view a tab, and makes one of them the last one used. */
function withUse(open: OpenTabs, active: string, view: string[], after = open.recent.at(-1) ?? ""): Omit<OpenTabs, "pairs"> {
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
  const view = inView(open);
  const { tabs, recent } = withUse(open, active, view, after);
  // What is seen together belongs together, and what is seen alone doesn't.
  const pairs = open.pairs.filter((pair) => pair.every((id) => tabs.includes(id) && !view.includes(id)));
  if (open.second && !view.includes(CHOOSE)) pairs.push([open.first, open.second]);
  return { ...open, tabs: tabGroups({ tabs, pairs }).flat(), recent, pairs, active };
}

/** What is open on arriving at an address: what it shows, and the tabs from before. */
export function arriveAt(kept: OpenTabs, first: string, second: string | null): OnScreen {
  const age = (id: string) => kept.recent.indexOf(id);
  const isBack = second && pairOf(kept, first)?.[1] === second && age(second) > age(first);
  const active = second && (isBack || kept.recent.at(-1) === second) ? second : first;
  return using({ ...kept, first, second, active }, active);
}

const otherSide = ({ first, second }: OnScreen, id: string) => (id === second ? first : second);
/** Puts one in the place of another that is in view. A notebook always goes where one is being chosen. */
function put(open: OnScreen, id: string, wanted: string): OnScreen {
  const at = !paperIn(id) && open.second && inView(open).includes(CHOOSE) ? CHOOSE : wanted;
  return at === open.second ? { ...open, second: id } : { ...open, first: id };
}

/** Shows one where the one in use is, or goes to it when it is in view. */
export function openHere(open: OnScreen, id: string, at = open.active): OnScreen {
  return using(inView(open).includes(id) ? open : put(open, id, at), id);
}

/** Goes to a tab: with a pair the other of the two comes too, and one by itself opens where the one in use is. */
export function goToTab(open: OnScreen, id: string): OnScreen {
  const pair = pairOf(open, id);
  const wanted = !paperIn(id) && inView(open).includes(CHOOSE);
  return pair && !wanted ? using({ ...open, first: pair[0], second: pair[1] }, id) : openHere(open, id);
}

/** Shows one alone. If it was in a pair, that is no more; a pair it takes the place of stays. */
export const showAlone = (open: OnScreen, id: string): OnScreen => using({ ...open, first: id, second: null }, id);

/** Makes two tabs of a pair again. If it is in view, the one in use stays there. */
export function separate(open: OnScreen, id: string): OnScreen {
  if (inView(open).includes(id)) return showAlone(open, open.active);
  return { ...open, pairs: open.pairs.filter((pair) => !pair.includes(id)) };
}

/** Shows one beside another, by default the one in use, which can stay the one in use. */
export function openBeside(open: OnScreen, id: string, to = open.active, stays = false): OnScreen {
  const { first, second } = open;
  const done = (next: OnScreen) => using(next, stays && inView(next).includes(to) ? to : id);
  if (inView(open).includes(id)) return done(open);
  if (second) return done(put(open, id, otherSide(open, to)!));
  // A paper goes to the left of what is written about it.
  return done(paperIn(id) && !paperIn(first) ? { ...open, first: id, second: first } : { ...open, second: id });
}

/** Puts one on a side. What was alone in view goes to the other side. */
export function openOn(open: OnScreen, id: string, side: Side): OnScreen {
  if (inView(open).includes(CHOOSE)) return openOn(closeSide(open, CHOOSE), id, side); // no longer a question
  const { first, second } = open;
  // Already in view, it changes places with the other, or with what was used before it.
  const stays = second ? (first === id ? second : second === id ? first : side === "left" ? second : first) : first === id ? open.recent.findLast((each) => each !== id) : first;
  if (!stays) return open;
  return using({ ...open, first: side === "left" ? id : stays, second: side === "left" ? stays : id }, id);
}

/** Takes one of two out of view. Its tab stays. */
export function closeSide(open: OnScreen, id: string): OnScreen {
  const rest = otherSide(open, id);
  return rest ? using({ ...open, first: rest, second: null }, rest) : open;
}

/** Closes a tab, and says which one to go to if it was the one in view: the last one used before, of those `near`. */
export function withoutTab({ tabs, recent, pairs }: OpenTabs, id: string, near: (id: string) => boolean = () => true): OpenTabs & { next: string | null } {
  const rest = { tabs: without(tabs, id), recent: without(recent, id), pairs: pairs.filter((pair) => !pair.includes(id)) };
  return { ...rest, next: rest.recent.findLast(near) ?? rest.tabs.slice(tabs.indexOf(id)).find(near) ?? rest.tabs.findLast(near) ?? null };
}

/** Closes a tab. Null when nothing is left to take its place. */
export function closeTab(open: OnScreen, id: string, near?: (id: string) => boolean): OnScreen | null {
  const { next, ...rest } = withoutTab(open, id, near);
  if (!inView(open).includes(id)) return { ...open, ...rest };
  if (open.second && otherSide(open, id) !== CHOOSE) return closeSide({ ...open, ...rest }, id);
  return next ? goToTab({ ...open, ...rest, first: next, second: null, active: next }, next) : null;
}

/** Moves a tab, with the other of its pair, to where another one is. */
export function moveTab(open: Pick<OpenTabs, "tabs" | "pairs">, id: string, to: string): string[] {
  const groups = tabGroups(open);
  const [from, at] = [id, to].map((tab) => groups.findIndex((group) => group.includes(tab)));
  if (from === at || from < 0 || at < 0) return open.tabs;
  groups.splice(at, 0, ...groups.splice(from, 1));
  return groups.flat();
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
export const NOTHING: OpenTabs = { tabs: [], recent: [], pairs: [] };
let now: OpenTabs | null = null;

export function openTabs(): OpenTabs {
  if (now || typeof window === "undefined") return now ?? NOTHING;
  const ids = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : []);
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { tabs?: unknown; recent?: unknown; pairs?: unknown } | null;
    const tabs = ids(saved?.tabs);
    const free = new Set(tabs);
    const pairs = (Array.isArray(saved?.pairs) ? saved.pairs : []).map(ids).filter((pair): pair is Pair => pair.length === 2 && pair.every((id) => free.has(id)) && pair.every((id) => free.delete(id)));
    now = { tabs, recent: ids(saved?.recent), pairs };
  } catch {
    now = NOTHING;
  }
  return now;
}

export function keepTabs({ tabs, recent, pairs }: OpenTabs): void {
  now = { tabs, recent, pairs };
  keep(KEY, { ...now, at: Date.now() });
}
