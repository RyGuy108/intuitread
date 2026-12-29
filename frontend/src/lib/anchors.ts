/**
 * Highlights are anchored by their quote, so a highlight made in one view can be found in the
 * other. Matching ignores whitespace and hyphens, which differ between the PDF text layer
 * (line breaks, "hyphen-\nated" words) and the reflowed text view, and "^", which only the text
 * view writes before a power ("10^21", "2^{k/8}").
 */

const SKIP = /[\s\u00ad\-\u2010\u2011^]/;

export interface Compact {
  text: string;
  /** For each character of `text`, its index in the original string. */
  map: number[];
}

function compact(source: string): Compact {
  let text = "";
  const map: number[] = [];
  let inPower = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (SKIP.test(char)) continue;
    if (inPower ? char === "}" : char === "{" && source[index - 1] === "^") {
      inPower = !inPower;
      continue;
    }
    text += char.toLowerCase();
    map.push(index);
  }
  return { text, map };
}

/** Where `quote` occurs in `haystack`, as [start, end) indices into the original haystack. */
export function findQuote(haystack: string | Compact, quote: string): [number, number] | null {
  const hay = typeof haystack === "string" ? compact(haystack) : haystack;
  const needle = compact(quote).text;
  if (needle.length < 2) return null;
  const at = hay.text.indexOf(needle);
  if (at === -1) return null;
  return [hay.map[at], hay.map[at + needle.length - 1] + 1];
}

/** Shorter pieces of a quote are too likely to match somewhere else on the page. */
const MIN_PART = 12;

/**
 * The part of `quote` that is on this page when the quote runs over a page break: its longest
 * beginning on the first page ("start"), its longest ending on the last ("end").
 */
export function findQuotePart(haystack: string | Compact, quote: string, part: "start" | "end"): [number, number] | null {
  const hay = typeof haystack === "string" ? compact(haystack) : haystack;
  const needle = compact(quote).text;
  const piece = (length: number) => (part === "start" ? needle.slice(0, length) : needle.slice(needle.length - length));
  // Every shorter beginning (or ending) of a piece that is there is there too.
  let found = 0;
  for (let low = MIN_PART, high = needle.length; low <= high; ) {
    const middle = (low + high) >> 1;
    if (hay.text.includes(piece(middle))) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (!found) return null;
  const at = part === "start" ? hay.text.lastIndexOf(piece(found)) : hay.text.indexOf(piece(found));
  return [hay.map[at], hay.map[at + found - 1] + 1];
}

export interface Segment {
  text: string;
  /** The highlight covering this piece, if any. */
  mark?: string;
}

/**
 * Split each block of text into plain and highlighted pieces. `marks` are quotes with ids; each
 * is looked up in the blocks joined by "\n" so a quote may span block boundaries.
 */
export function segmentBlocks(blocks: string[], marks: { id: string; quote: string }[]): Segment[][] {
  const joined = blocks.join("\n");
  const hay = compact(joined);
  const owner: (string | undefined)[] = new Array(joined.length);
  for (const mark of marks) {
    const found = findQuote(hay, mark.quote);
    if (!found) continue;
    for (let index = found[0]; index < found[1]; index += 1) owner[index] ??= mark.id;
  }
  const result: Segment[][] = [];
  let offset = 0;
  for (const block of blocks) {
    const segments: Segment[] = [];
    for (let index = 0; index < block.length; index += 1) {
      const mark = owner[offset + index];
      const last = segments[segments.length - 1];
      if (last && last.mark === mark) last.text += block[index];
      else segments.push(mark ? { text: block[index], mark } : { text: block[index] });
    }
    result.push(segments.length ? segments : [{ text: "" }]);
    offset += block.length + 1;
  }
  return result;
}
