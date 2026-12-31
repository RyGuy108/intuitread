// Where the reader was, so that the app opens there again after it was closed, reloaded or crashed.
// All of it is kept in this browser as it changes, not only on the way out. What is on the server
// for other devices is just the last page of each paper.

import { forget, keep } from "./durable";
import { paperTab } from "./notebook-tabs";
import { screenIn } from "./passage-link";
import { isAlone, wasPoppedOut } from "./windows";

const LAST_KEY = "intuitread.last";
const SPOT = "intuitread.spot.";
/** In a tab for as long as it is open: it has been in the app before. */
const TAB_KEY = "intuitread.tab";
const MAIN_LOCK = "intuitread.main";
const FRESH = "?fresh=1";
const KEPT_SPOTS = 200;
/** The server's clock and this one may differ by this much, or its record come this much later. */
const SAME_TIME = 60_000;

function read<T>(key: string): Partial<T> | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return value && typeof value === "object" ? (value as Partial<T>) : null;
  } catch {
    return null; // storage is blocked, or not ours
  }
}

/** The page the main window was at. */
export interface Last {
  /** Path and query. */
  path: string;
  /** How far down the library was scrolled. */
  scrolled: number;
  /** Whose library it was: someone else on this computer starts afresh. */
  user: string | null;
  tab: string;
  at: number;
}

/** Whether a page is one to come back to: the library with what it shows, or a paper. */
export function canReturnTo(path: string): boolean {
  return /^\/($|\?)|^\/(papers|notebooks)\/[\w-]+\/?($|\?)/.test(path) && !isAlone(path.split("?")[1] ?? "");
}

/** The last place of this person, or of whoever was here last when that is not known yet. */
export const lastPlace = (user: string | null | undefined): Last | null => {
  const last = read<Last>(LAST_KEY);
  return last && typeof last.path === "string" && canReturnTo(last.path) && (user === undefined || last.user === user)
    ? { path: last.path, scrolled: Number(last.scrolled) || 0, user: last.user ?? null, tab: String(last.tab), at: Number(last.at) || 0 }
    : null;
};

/** The address of the page as it was loaded or returned to, until the reader goes elsewhere. */
let returnedTo: string | null = null;
let libraryScroll = 0;

/** Whether this is the paper the app came back to, rather than one just opened. */
export function isReturn(paperId: string): boolean {
  const [path, search = ""] = (returnedTo ?? "").split("?");
  const shown = screenIn(path, search);
  return !!shown && [shown.first, shown.second].includes(paperTab(paperId));
}
/** Papers are opened again from their tabs, at this address: as they were left, not at their start. */
export const returnToTabs = (address: string) => void (returnedTo = address);
export const leftPlace = () => void (returnedTo = null);

/** How far down to scroll the library that was come back to, once. */
export function takeLibraryScroll(): number {
  const scrolled = libraryScroll;
  libraryScroll = 0;
  return scrolled;
}

/** Scrolls down once the page is long enough, unless the reader is quicker. */
export function scrollWhenReady(top: number): () => void {
  if (!top) return () => {};
  const signs = ["wheel", "pointerdown", "keydown", "touchmove"] as const;
  const until = performance.now() + 5000;
  const timer = setInterval(() => {
    window.scrollTo({ top, behavior: "instant" });
    if (Math.abs(window.scrollY - top) < 2 || performance.now() > until) stop();
  }, 50);
  const stop = () => {
    clearInterval(timer);
    for (const sign of signs) window.removeEventListener(sign, stop);
  };
  for (const sign of signs) window.addEventListener(sign, stop, { passive: true });
  return stop;
}

/** Whether this tab has been in the app before. */
export function knownTab(): boolean {
  try {
    return window.sessionStorage.getItem(TAB_KEY) !== null;
  } catch {
    return true; // storage is blocked, and then there is nothing to go back to
  }
}

/**
 * Where a page that was just loaded should go instead: only from the plain address of the app, and
 * only in a new tab or a newly started app. In a tab that has been in the app, "/" means the library.
 */
export function placeToReturnTo(user: string | null | undefined): Last | null {
  const { pathname, search } = window.location;
  returnedTo = pathname + search;
  const last = lastPlace(user);
  if (last?.path === pathname + search) libraryScroll = last.scrolled;
  // The desktop app adds `fresh` to ask for the library itself, to show papers that were just added
  // or in a second window.
  if (knownTab() || pathname !== "/" || search || !last || last.path === "/") return null;
  // It has a window of its own since.
  return wasPoppedOut(last.path) ? null : last;
}

/** Goes there, as far as this module is concerned. */
export function returning(last: Last): void {
  returnedTo = last.path;
  libraryScroll = last.path.split("?")[0] === "/" ? last.scrolled : 0;
}

/** Whether the app is open in another tab: this one is then for something else. */
export async function openElsewhere(): Promise<boolean> {
  const held = await navigator.locks?.query().catch(() => null);
  return !!held?.held?.some((lock) => lock.name === MAIN_LOCK);
}

/** Keeps the place of this window from now on. Returns the stop. */
export function keepPlace(user: () => string | null | undefined): () => void {
  if (isAlone(window.location.search)) return () => {};
  if (window.location.search === FRESH) window.history.replaceState(null, "", "/");
  let tab = "";
  try {
    tab = window.sessionStorage.getItem(TAB_KEY) || Math.random().toString(36).slice(2);
    window.sessionStorage.setItem(TAB_KEY, tab);
  } catch {
    // storage is blocked
  }
  const letGo = new AbortController();
  // Let go of by the browser itself when the tab closes or crashes.
  void navigator.locks
    ?.request(MAIN_LOCK, { mode: "shared", signal: letGo.signal }, () => new Promise<void>((done) => letGo.signal.addEventListener("abort", () => done())))
    .catch(() => undefined);
  let kept = "";
  const keepNow = () => {
    const path = window.location.pathname + window.location.search;
    // A second more, and it is known whose library this is.
    if (!canReturnTo(path) || user() === undefined) return;
    const place = { path, scrolled: window.location.pathname === "/" ? Math.round(window.scrollY) : 0, user: user() ?? null, tab };
    const now = JSON.stringify(place);
    if (now === kept) return;
    kept = now;
    keep(LAST_KEY, { ...place, at: Date.now() } satisfies Last);
  };
  // Of several tabs, the one that was used last is the one to come back to.
  const onFocus = () => {
    kept = "";
    keepNow();
  };
  const timer = setInterval(() => document.hasFocus() && keepNow(), 1000);
  const onLeave = () => (read<Last>(LAST_KEY)?.tab ?? tab) === tab && keepNow();
  if (document.hasFocus()) keepNow();
  window.addEventListener("focus", onFocus);
  window.addEventListener("pagehide", onLeave);
  return () => {
    clearInterval(timer);
    letGo.abort();
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("pagehide", onLeave);
  };
}

/** Where on the pages the top of the view is. */
export interface PagePlace {
  page: number;
  /** As a part of the page's height, so that it is still right at another zoom. */
  fraction: number;
  /** Pixels scrolled sideways. */
  left: number;
}

/** How a paper was left. */
export interface Spot extends PagePlace {
  at: number;
  scale: number;
  /** Whether the panel lay over the paper, as it does in a narrow window. */
  narrow: boolean;
  panelOpen: boolean;
  /** Whether the strip that stands for the closed panel was taken away too. */
  panelHidden: boolean;
  tab: string;
  askMode: string;
  contentsOpen: boolean;
  figuresOpen: boolean;
  folds: Record<string, boolean>;
  /** A question typed but not sent. */
  question: string;
}

export function readSpot(paperId: string): Spot | null {
  if (typeof window === "undefined") return null;
  const spot = read<Spot>(SPOT + paperId);
  if (!spot || !Number.isFinite(spot.page) || !Number.isFinite(spot.fraction) || !Number.isFinite(spot.scale)) return null;
  return {
    at: Number(spot.at) || 0,
    page: Math.max(1, Math.floor(spot.page!)),
    fraction: spot.fraction!,
    left: Number(spot.left) || 0,
    scale: spot.scale!,
    narrow: !!spot.narrow,
    panelOpen: !!spot.panelOpen,
    panelHidden: !!spot.panelHidden,
    tab: String(spot.tab),
    askMode: String(spot.askMode),
    contentsOpen: !!spot.contentsOpen,
    figuresOpen: !!spot.figuresOpen,
    folds: spot.folds && typeof spot.folds === "object" ? spot.folds : {},
    question: typeof spot.question === "string" ? spot.question : "",
  };
}

export const keepSpot = (paperId: string, spot: Spot) => keep(SPOT + paperId, spot);

export const forgetSpot = (paperId: string) => forget(SPOT + paperId);

/** Forgets the papers left longest ago, so that this never fills the browser's storage. */
export function pruneSpots(): void {
  try {
    const keys = Object.keys(window.localStorage).filter((key) => key.startsWith(SPOT));
    if (keys.length <= KEPT_SPOTS) return;
    const byAge = keys.map((key) => ({ key, at: read<Spot>(key)?.at ?? 0 })).sort((a, b) => b.at - a.at);
    for (const { key } of byAge.slice(KEPT_SPOTS)) forget(key);
  } catch {
    // storage is blocked
  }
}

/** Whether the paper was read further on another device since it was left here. */
export function readSince(spot: Spot, paper: { last_page: number | null; last_opened_at: string | null }): boolean {
  if (!paper.last_opened_at || !paper.last_page || paper.last_page === spot.page) return false;
  return Date.parse(paper.last_opened_at) > spot.at + SAME_TIME;
}
