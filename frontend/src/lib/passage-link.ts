import type { Passage, PassageSource } from "./api";
import { CHOOSE, paperIn, paperTab } from "./notebook-tabs";
import { ALONE } from "./windows";

/** Where a search result opens its paper, and how to get back to the results. */
export interface PassageTarget {
  page: number | null;
  /** The sentence to scroll to and flash. */
  quote: string | null;
  /** Open at the reader's own summary, to edit it. */
  summary: boolean;
  /** The library's address, with the search or folder the reader came from. */
  back: string;
  /** What the back button says. */
  backLabel: string;
}

export function passageHref(paperId: string, passage: Passage | null, libraryQuery: string): string {
  const text = passage?.parts.map((part) => part.text).join("") ?? "";
  // A margin note is not in the paper's text; its page is as close as a link gets.
  const quote = passage?.quote ?? (passage?.kind === "note" || passage?.kind === "summary" ? "" : text);
  return paperHref(paperId, passage?.page_number ?? null, quote, libraryQuery);
}

/** The same for a passage that an answer cites or that connects to another. */
export function sourceHref({ paper_id, page_number, quote, kind }: PassageSource, libraryQuery = ""): string {
  return paperHref(paper_id, page_number, kind === "note" || kind === "summary" ? "" : quote, libraryQuery);
}

const id = (text: string | null) => (text && /^[\w-]+$/.test(text) ? text : null);

/** What an address shows: a paper or a notebook, and what is beside it. Null for other pages. */
export function screenIn(pathname: string, search: URLSearchParams | string): { first: string; second: string | null } | null {
  const [, kind, name] = /^\/(papers|notebooks)\/([\w-]+)\/?$/.exec(pathname) ?? [];
  if (!name) return null;
  const params = new URLSearchParams(search);
  const paper = id(params.get("paper"));
  const first = kind === "papers" ? paperTab(name) : name;
  const second = paper ? paperTab(paper) : id(params.get(kind === "papers" ? "notebook" : "beside"));
  return { first, second: second === first ? null : second };
}

/**
 * The address of that. `kept` is what stays of the address before it: the way back, and the window.
 * A place is in the paper, or in the first of two.
 */
export function screenHref(first: string, second: string | null = null, kept: URLSearchParams | string = "", place?: { page: number | null; quote: string | null }): string {
  const before = new URLSearchParams(kept);
  const params = new URLSearchParams();
  if (place?.page) params.set("page", String(place.page));
  if (place?.quote) params.set("quote", place.quote);
  for (const name of ["back", ALONE]) if (before.has(name)) params.set(name, before.get(name)!);
  const paper = paperIn(first);
  const beside = second && paperIn(second);
  if (beside) params.set("paper", beside);
  else if (second && second !== CHOOSE) params.set(paper ? "notebook" : "beside", second);
  return `${paper ? `/papers/${paper}` : `/notebooks/${first}`}${params.size ? `?${params}` : ""}`;
}

/** Where a citation in a notebook leads: the paper at that sentence, with the notebook beside it. */
export const notebookPassageHref = (place: { paperId: string; page: number | null; quote: string | null }, notebookId: string): string => screenHref(paperTab(place.paperId), notebookId, "", place);

function paperHref(paperId: string, page: number | null, quote: string, libraryQuery: string): string {
  const params = new URLSearchParams();
  if (page) params.set("page", String(page));
  if (quote) params.set("quote", quote);
  if (libraryQuery) params.set("back", libraryQuery);
  return `/papers/${paperId}${params.size ? `?${params}` : ""}`;
}

/** Changes what the address says of this page, leaving the rest; null takes something out. */
export function changeAddress(change: Record<string, string | null>): void {
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries(change)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const next = params.size ? `?${params}` : "";
  if (next !== search) window.history.replaceState(null, "", `${pathname}${next}`);
}

export function readPassageTarget(search: string): PassageTarget {
  const params = new URLSearchParams(search);
  const page = Number(params.get("page"));
  const back = params.get("back");
  const from = new URLSearchParams(back ?? "");
  return {
    page: Number.isInteger(page) && page > 0 ? page : null,
    quote: params.get("quote"),
    summary: params.has("summary"),
    // Always a query on the library's own page, whatever the address says.
    back: back ? `/?${from}` : "/",
    backLabel: from.has("q") ? "Back to search results" : from.has("draft") ? "Back to your draft" : from.has("ask") ? "Back to your question" : (from.get("tab") ?? from.get("view")) === "notebooks" ? "Back to your notebooks" : "Back to library",
  };
}
