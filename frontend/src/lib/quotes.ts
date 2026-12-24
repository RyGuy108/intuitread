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

/** Letters and digits only, so that markup, ellipses and line breaks make no difference. */
const letters = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Shorter blocks than this could match a sentence by chance. */
const MIN_LETTERS = 12;
/** Where the answer says the sentence is from: "(pp. 6-7)" or "[p. 6]". */
const PAGES = /[([]\s*(?:pp?\.|pages?)[^)\]]*[)\]]/gi;
/** What else may stand beside the sentence in the same block, such as "Section 4". */
const MAX_BESIDE = 16;

/**
 * The checked quotes that a block quote in an answer writes out, or none when the block says
 * anything more. A checked quote can be longer than the block: it is carried on to the end of its
 * sentence.
 */
export function quotesInBlock(block: string, citations: Citation[]): Citation[] {
  let left = letters(block.replace(PAGES, ""));
  if (left.length < MIN_LETTERS) return [];
  const whole = citations.filter((c) => letters(c.quote).includes(left));
  if (whole.length) return whole.slice(0, 1);
  const found = citations.filter((c) => {
    const quote = letters(c.quote);
    if (quote.length < MIN_LETTERS || !left.includes(quote)) return false;
    left = left.replace(quote, "");
    return true;
  });
  return left.length <= MAX_BESIDE ? found : [];
}

/** The checked quotes that an answer does not already show as block quotes. */
export function quotesNotShown(answer: string, citations: Citation[]): Citation[] {
  const blocks = answer.match(/^[ \t]*>.*(?:\n[ \t]*>.*)*/gm) ?? [];
  const shown = new Set(blocks.flatMap((block) => quotesInBlock(block, citations)));
  return citations.filter((c) => !shown.has(c));
}
