import type { Passage, PassageSource } from "./api";

/** Where a search result opens its paper, and how to get back to the results. */
export interface PassageTarget {
  page: number | null;
  /** The sentence to scroll to and flash. */
  quote: string | null;
  /** The notebook to open beside the paper. */
  notebook: string | null;
  /** Open at the reader's own summary, to edit it. */
  summary: boolean;
  /** The library's address with the search, for the reader's back button. */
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

/** Notebooks on their own page: one, or two beside each other. */
export const notebooksHref = (id: string, beside?: string | null): string => `/notebooks/${id}${beside ? `?beside=${beside}` : ""}`;

/** The notebook that an address asks for beside the page's own. */
export function besideIn(search: URLSearchParams | string, id: string): string | null {
  const beside = new URLSearchParams(search).get("beside") ?? "";
  return /^[\w-]+$/.test(beside) && beside !== id ? beside : null;
}

/**
 * Where a citation in a notebook leads: the paper at that sentence, with the notebook beside it.
 * `from` is the page it is on, when that has two notebooks, to come back to both.
 */
export function notebookPassageHref(
  place: { paperId: string; page: number | null; quote: string | null },
  notebookId: string,
  from: { id: string; beside: string | null } = { id: notebookId, beside: null },
): string {
  const href = paperHref(place.paperId, place.page, place.quote ?? "", "");
  const id = encodeURIComponent(notebookId);
  const back = `from=${encodeURIComponent(from.id)}${from.beside ? `&beside=${encodeURIComponent(from.beside)}` : ""}`;
  return `${href}${href.includes("?") ? "&" : "?"}notebook=${id}&${back}`;
}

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
  const notebookIn = (name: string) => (/^[\w-]+$/.test(params.get(name) ?? "") ? params.get(name) : null);
  // Beside the paper, and the one whose link led here: a notebook can be opened, changed or closed
  // on a page that was reached from the library.
  const notebook = notebookIn("notebook");
  const origin = notebookIn("from");
  return {
    page: Number.isInteger(page) && page > 0 ? page : null,
    quote: params.get("quote"),
    summary: params.has("summary"),
    notebook,
    // Always a query on the library's own page, whatever the address says.
    back: back ? `/?${from}` : origin ? notebooksHref(origin, besideIn(params, origin)) : "/",
    backLabel: !back && origin ? (besideIn(params, origin) ? "Back to your notebooks" : "Back to your notebook") : from.has("q") ? "Back to search results" : from.has("draft") ? "Back to your draft" : from.has("ask") ? "Back to your question" : "Back to library",
  };
}
