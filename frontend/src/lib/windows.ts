// Papers and notebooks in windows of their own, beside each other or on another screen, that work
// as one app: each has at most one such window, links to it go there, and what is saved in one window shows
// in the others. The windows talk over a BroadcastChannel, which every window of this browser hears,
// however it was opened. In the desktop app the same calls open real windows (see docs/desktop.md).

import { forget, keep } from "./durable";

/** In the address of a page that has a window to itself, so that it still does after a reload. */
export const ALONE = "window";
/** The window that others are opened from: the one with the library. */
const MAIN = "main";
const SIZE_KEY = "intuitread.window";
/** One for each window that is open, or was when the app was closed, to be opened again. */
const POPPED = "intuitread.popout.";
/** A window that is only being reloaded is heard from again within this time. */
const RELOAD_MS = 3000;

export interface Place {
  page: number | null;
  quote: string | null;
}

type Message =
  | { type: "who" }
  | { type: "here" | "gone"; name: string }
  | { type: "show"; name: string; place: Place }
  | { type: "saved" }
  /** The paper that a window with the rest of the app is at, or none. */
  | { type: "reading"; from: string; paperId: string | null; main: boolean }
  | { type: "place"; to: string; paperId: string; place: Place }
  | { type: "placed"; from: string };

export const paperWindow = (paperId: string) => `paper-${paperId}`;
export const notebookWindow = (notebookId: string) => `notebook-${notebookId}`;

/** The windows open now, by name, as far as they have been heard of. */
const open = new Set<string>();
const watching = new Set<(open: ReadonlySet<string>) => void>();
const savedElsewhere = new Set<() => void>();
const ID = Math.random().toString(36).slice(2);
/** The papers open in windows that have the rest of the app too. */
const reading = new Map<string, { paperId: string; main: boolean }>();
let readingHere: { paperId: string; onShow: (place: Place) => void } | null = null;
const answered = new Set<string>();
let me: { name: string; onShow: (place: Place) => void } | null = null;
let channel: BroadcastChannel | null = null;

/** Joins the other windows. Nothing here is needed to read a paper, so it never throws. */
function join(): BroadcastChannel | null {
  if (channel || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel("intuitread.windows");
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === "who") {
      if (me) tell({ type: "here", name: me.name });
      if (readingHere) tellReading();
    } else if (data.type === "here") {
      open.add(data.name);
      watching.forEach((callback) => callback(open));
    } else if (data.type === "gone") {
      open.delete(data.name);
      // Closed on its own, while the app goes on. When all of it is closed, nobody is left to do this.
      setTimeout(() => !open.has(data.name) && forgetWindow(data.name), RELOAD_MS);
    } else if (data.type === "show") {
      if (me?.name === data.name) me.onShow(data.place);
    } else if (data.type === "reading") {
      if (data.paperId) reading.set(data.from, { paperId: data.paperId, main: data.main });
      else reading.delete(data.from);
    } else if (data.type === "place") {
      if (data.to !== ID || readingHere?.paperId !== data.paperId) return;
      tell({ type: "placed", from: ID });
      readingHere.onShow(data.place);
    } else if (data.type === "placed") {
      answered.add(data.from);
    } else if (data.type === "saved") savedElsewhere.forEach((callback) => callback());
  };
  tell({ type: "who" });
  return channel;
}

function tell(message: Message): void {
  join()?.postMessage(message);
}

export function isAlone(search: string): boolean {
  return new URLSearchParams(search).get(ALONE) === "1";
}

export const BLOCKED = "Your browser blocked the new window. Allow pop-ups for IntuitRead in the address bar, then try again.";

/** Whether a page can be given its own window here. Phones and tablets show one at a time. */
export const canOpenWindows = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

/** This page is the window called `name`, until the returned function is called. */
export function beWindow(name: string, onShow: (place: Place) => void): () => void {
  const mine = { name, onShow };
  me = mine;
  tell({ type: "here", name });
  const keepHere = () => keepWindow(name);
  keepHere();
  window.addEventListener("blur", keepHere);
  const leave = () => {
    keepSize();
    keepHere();
    // It may take a moment to close. A window that asks meanwhile must not hear that this one is open.
    if (me === mine) me = null;
    tell({ type: "gone", name });
  };
  // A page the browser kept while it was away is back.
  const back = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    me = mine;
    tell({ type: "here", name });
  };
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", back);
  return () => {
    window.removeEventListener("blur", keepHere);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", back);
    if (me === mine) me = null;
    forgetWindow(name);
    tell({ type: "gone", name });
  };
}

function tellReading(): void {
  const main = window.name === MAIN || inDesktopApp();
  // The main window can be brought forward. A tab in the background can't.
  tell({ type: "reading", from: ID, paperId: main || !document.hidden ? (readingHere?.paperId ?? null) : null, main });
}

/** This window, with the rest of the app in it, is at a paper: links in windows apart lead here. */
export function beReading(paperId: string, onShow: (place: Place) => void): () => void {
  const mine = { paperId, onShow };
  readingHere = mine;
  tellReading();
  // Its own window was closed a moment ago, so this is where to come back to.
  if (!open.has(paperWindow(paperId))) forgetWindow(paperWindow(paperId));
  const leave = () => {
    if (readingHere === mine) readingHere = null;
    tell({ type: "reading", from: ID, paperId: null, main: false });
  };
  const back = () => {
    readingHere = mine;
    tellReading();
  };
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", back);
  document.addEventListener("visibilitychange", tellReading);
  return () => {
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", back);
    document.removeEventListener("visibilitychange", tellReading);
    if (readingHere === mine) leave();
  };
}

/** Shows a place in a paper that another window is at. False when none is. */
function showWhereRead(paperId: string, place: Place): boolean {
  const [to, at] = [...reading].findLast(([, each]) => each.paperId === paperId) ?? [];
  if (!to || !at) return false;
  answered.delete(to);
  tell({ type: "place", to, paperId, place });
  // One that crashed never said that it was closed: the next click opens the paper anew.
  setTimeout(() => !answered.has(to) && reading.delete(to), 1000);
  if (at.main) showMainWindow();
  return true;
}

/**
 * Shows a paper in the window it belongs in, when that is not this one: its own, or, from a window
 * that is itself apart, the one that is at it, or else a new one. "here" leaves it to this window.
 */
export function showPaper(paperId: string, place: Place): "shown" | "blocked" | "here" {
  if (showHere(paperId, place)) return "shown";
  const apart = isAlone(window.location.search);
  if (!hasWindow(paperWindow(paperId))) {
    if (!apart) return "here";
    if (showWhereRead(paperId, place)) return "shown";
  }
  return openPaperWindow(paperId, place) ? "shown" : "blocked";
}

/** From a window apart: goes to a page of the app in the window for it. False when it stays here. */
export function leaveTo(href: string): boolean {
  if (!isAlone(window.location.search)) return false;
  const target = linkTarget(href, window.location.origin);
  return target?.notebookId ? openNotebookWindow(target.notebookId) : showMainWindow(href);
}

/** Calls back when a window has opened. Returns the stop. */
export function onWindows(callback: (open: ReadonlySet<string>) => void): () => void {
  join();
  watching.add(callback);
  return () => void watching.delete(callback);
}

/** Starts hearing which windows are open, so that a click can be answered at once. */
export const watchWindows = () => void join();

export const hasWindow = (name: string) => open.has(name);

/** Shows a place in this window's own paper. False when this is not that paper's window. */
export function showHere(paperId: string, place: Place): boolean {
  if (me?.name !== paperWindow(paperId)) return false;
  me.onShow(place);
  return true;
}

/**
 * What is asked of the server to be done, but changes nothing that another window shows: looking
 * things up, and signs of life. A notebook's text is saved every second while it is being written.
 */
const QUIET =
  /\/(opened|keep-ready|references|cited-passage|code\/read|manuscripts\/read|places|find|lookup|to-cite|content)$|\/preview\/|^\/(ai|account)\//;

/** Something was saved here: the other windows read theirs again. */
export function announceSaved(path: string): void {
  if (!QUIET.test(path.split("?")[0])) tell({ type: "saved" });
}

/** Calls back when another window has saved something. Returns the stop. */
export function onSavedElsewhere(callback: () => void): () => void {
  join();
  savedElsewhere.add(callback);
  return () => void savedElsewhere.delete(callback);
}

export interface Box {
  width: number;
  height: number;
  left: number;
  top: number;
}

/** The half of the screen with less of this window on it, so that both can be seen. */
export function besides(from: { left: number; width: number }, free: Box): Box {
  const width = Math.min(1100, Math.max(480, Math.floor(free.width / 2)));
  const middle = from.left + from.width / 2;
  const onRight = middle <= free.left + free.width / 2;
  return { width, height: free.height, left: onRight ? free.left + free.width - width : free.left, top: free.top };
}

const features = ({ width, height, left, top }: Box) => `popup,width=${width},height=${height},left=${left},top=${top}`;

/** Where the next window opens: not exactly over another one that is there already. */
function nextBox(): Box {
  const box = usualBox();
  const down = 28 * open.size;
  return { ...box, left: box.left + down, top: box.top + down };
}

function usualBox(): Box {
  try {
    const box = JSON.parse(window.localStorage.getItem(SIZE_KEY) ?? "null") as Box | null;
    if (box && [box.width, box.height, box.left, box.top].every(Number.isFinite)) return box;
  } catch {
    // storage is blocked: beside this window, then
  }
  const free = window.screen as Screen & { availLeft?: number; availTop?: number };
  return besides(
    { left: window.screenX, width: window.outerWidth },
    // The height leaves room for the title bar, which is not part of what is asked for.
    { left: free.availLeft ?? 0, top: free.availTop ?? 0, width: free.availWidth, height: free.availHeight - 64 },
  );
}

const hereBox = (): Box => ({ width: window.innerWidth, height: window.innerHeight, left: window.screenX, top: window.screenY });

export interface Popped {
  name: string;
  path: string;
  box: Box;
  at: number;
}

function keepWindow(name: string): void {
  // The passage it was opened at is not where the reader is by now.
  keep(POPPED + name, { name, path: `${window.location.pathname}?${ALONE}=1`, box: hereBox(), at: Date.now() } satisfies Popped);
}

export const forgetWindow = (name: string) => forget(POPPED + name);

/** The windows to open again: open when the app was closed, and not open now. */
export function closedWindows(): Popped[] {
  try {
    return Object.keys(window.localStorage)
      .filter((key) => key.startsWith(POPPED) && !open.has(key.slice(POPPED.length)))
      .map((key) => JSON.parse(window.localStorage.getItem(key) ?? "null") as Popped | null)
      .filter((popped): popped is Popped => !!popped?.path?.startsWith("/") && !!popped.name && !!popped.box);
  } catch {
    return [];
  }
}

/** Whether a page has, or had when the app was closed, a window to itself. */
export function wasPoppedOut(path: string): boolean {
  const target = linkTarget(path, window.location.origin);
  try {
    const name = target && windowOf(target);
    return !!name && window.localStorage.getItem(POPPED + name) !== null;
  } catch {
    return false;
  }
}

/** Opens it again as it was. False when the browser blocked it: many allow only one for each click. */
export const reopenWindow = ({ name, path, box }: Popped) => openWindow(name, path, box);

/** Where the reader puts a window and how large they make it is where the next one opens. */
function keepSize(): void {
  if (!isAlone(window.location.search) || !window.innerWidth) return;
  try {
    window.localStorage.setItem(SIZE_KEY, JSON.stringify(hereBox()));
  } catch {
    // storage is full or blocked
  }
}

export const inDesktopApp = () => navigator.userAgent.includes("IntuitRead/");

/**
 * Brings the window called `name` forward, or opens it at `href`. False when the browser blocked it.
 * To be called from a click, as browsers allow it only then.
 */
function openWindow(name: string, href: string, box?: Box): boolean {
  if (inDesktopApp()) {
    // The app brings the window forward itself, and never hands it back.
    window.open(href, name, box && features(box));
    return true;
  }
  // So that the new window can find its way back to this one.
  if (!window.name) {
    window.name = MAIN;
    if (readingHere) tellReading();
  }
  // Without an address, a window that is open stays as it is: its place, and what is being typed.
  const target = window.open("", name, box && features(box));
  if (!target) return false;
  if (target.location.href === "about:blank") target.location.replace(href);
  target.focus();
  return true;
}

export function paperWindowHref(paperId: string, place?: Place): string {
  const params = new URLSearchParams({ [ALONE]: "1" });
  if (place?.page) params.set("page", String(place.page));
  if (place?.quote) params.set("quote", place.quote);
  return `/papers/${paperId}?${params}`;
}

/** Shows a paper in its own window, at a place in it if one is given. False when that was blocked. */
export function openPaperWindow(paperId: string, place?: Place): boolean {
  const name = paperWindow(paperId);
  const there = open.has(name);
  if (there && place?.page) tell({ type: "show", name, place });
  // The app loads any other address than the one that is showing.
  return openWindow(name, paperWindowHref(paperId, there && inDesktopApp() ? undefined : place), nextBox());
}

/** Shows a notebook in its own window. False when that was blocked. */
export const openNotebookWindow = (notebookId: string) => openWindow(notebookWindow(notebookId), `/notebooks/${notebookId}?${ALONE}=1`, nextBox());

/**
 * Shows the window with the library, from one that has a paper to itself. It stays at what it was
 * showing, unless it is to show something in particular, such as a literature review.
 */
export function showMainWindow(href = "/"): boolean {
  if (inDesktopApp()) return openWindow(MAIN, href);
  const target = window.open("", MAIN);
  if (!target) return false;
  if (href !== "/" || target.location.href === "about:blank") target.location.assign(href);
  target.focus();
  return true;
}

export interface LinkTo {
  paperId: string | null;
  notebookId: string | null;
  place: Place;
}

/** The name of the window that what a link leads to can have for itself. */
export const windowOf = ({ paperId, notebookId }: LinkTo) => (paperId ? paperWindow(paperId) : notebookId ? notebookWindow(notebookId) : null);

/** What a link inside the app leads to: a paper, a notebook, or (neither) the library. Undefined for other links. */
export function linkTarget(href: string, origin: string): LinkTo | undefined {
  const url = new URL(href, origin);
  if (url.origin !== origin) return undefined;
  const paper = /^\/papers\/([\w-]+)\/?$/.exec(url.pathname);
  const notebook = /^\/notebooks\/([\w-]+)\/?$/.exec(url.pathname);
  if (!paper && !notebook && url.pathname !== "/") return undefined;
  const page = Number(url.searchParams.get("page"));
  return {
    paperId: paper?.[1] ?? null,
    notebookId: notebook?.[1] ?? null,
    place: { page: Number.isInteger(page) && page > 0 ? page : null, quote: url.searchParams.get("quote") },
  };
}
