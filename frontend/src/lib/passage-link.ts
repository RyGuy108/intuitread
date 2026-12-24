import type { Passage } from "./api";

/** Where a search result opens its paper, and how to get back to the results. */
export interface PassageTarget {
  page: number | null;
  /** The sentence to scroll to and flash. */
  quote: string | null;
  /** The library's address with the search, for the reader's back button. */
  back: string;
}

export function passageHref(paperId: string, passage: Passage | null, libraryQuery: string): string {
  const params = new URLSearchParams();
  if (passage?.page_number) params.set("page", String(passage.page_number));
  const text = passage?.parts.map((part) => part.text).join("") ?? "";
  // A margin note is not in the paper's text; its page is as close as a link gets.
  const quote = passage?.quote ?? (passage?.kind === "note" || passage?.kind === "summary" ? "" : text);
  if (quote) params.set("quote", quote);
  if (libraryQuery) params.set("back", libraryQuery);
  return `/papers/${paperId}${params.size ? `?${params}` : ""}`;
}

export function readPassageTarget(search: string): PassageTarget {
  const params = new URLSearchParams(search);
  const page = Number(params.get("page"));
  const back = params.get("back");
  return {
    page: Number.isInteger(page) && page > 0 ? page : null,
    quote: params.get("quote"),
    // Always a query on the library's own page, whatever the address says.
    back: back ? `/?${new URLSearchParams(back)}` : "/",
  };
}
