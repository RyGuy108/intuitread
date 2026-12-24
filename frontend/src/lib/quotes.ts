import type { Citation } from "./api";

/** "p. 6", or "pp. 6–7" for a quote that runs over a page break. */
export const pageLabel = ({ page_number, page_end }: Citation): string =>
  page_end ? `pp. ${page_number}–${page_end}` : `p. ${page_number}`;

/**
 * A quote as it is shown. One that starts or stops inside a sentence says so with an ellipsis, so
 * a reader never takes part of a sentence for the whole claim.
 */
export function shownQuote(quote: string): string {
  const text = quote.trim();
  const starts = /^\p{Ll}/u.test(text) ? "… " : "";
  const stops = /[.?!:;…]["'”’)\]]*$/.test(text) ? "" : " …";
  return `${starts}${text}${stops}`;
}
