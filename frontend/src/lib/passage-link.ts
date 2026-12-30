import type { Passage, PassageSource } from "./api";

/** Where a search result opens its paper, and how to get back to the results. */
export interface PassageTarget {
  page: number | null;
  /** The sentence to scroll to and flash. */
  quote: string | null;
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

function paperHref(paperId: string, page: number | null, quote: string, libraryQuery: string): string {
  const params = new URLSearchParams();
  if (page) params.set("page", String(page));
  if (quote) params.set("quote", quote);
  if (libraryQuery) params.set("back", libraryQuery);
  return `/papers/${paperId}${params.size ? `?${params}` : ""}`;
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
    backLabel: from.has("q") ? "Back to search results" : from.has("draft") ? "Back to your draft" : from.has("ask") ? "Back to your question" : "Back to library",
  };
}
