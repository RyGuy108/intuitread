/** Mending words that a paper's lines break in two. */

const WORD = /[\p{L}\p{N}]+(?:[-\u2010][\p{L}\p{N}]+)*/gu;
/** A line that ends inside a word: what stands before it, and the word's part on this line. */
const BROKEN = /(^|[^\p{L}\p{N}])((?:[\p{L}\p{N}]+[-\u2010])*)([\p{L}\p{N}]+)([-\u2010\u00ad])$/u;
const OPENS = /^[\p{L}\p{N}]+/u;

/** How often a paper uses each word, and each pair of words with a hyphen between them. */
export type WordCounts = Map<string, number>;

export function countWords(lines: Iterable<string>): WordCounts {
  const counts: WordCounts = new Map();
  const add = (word: string) => counts.set(word, (counts.get(word) ?? 0) + 1);
  let broken = false;
  for (const line of lines) {
    // The two halves of a broken word are not words of the paper.
    const start = broken ? (OPENS.exec(line)?.[0].length ?? 0) : 0;
    broken = BROKEN.test(line);
    const whole = broken ? line.replace(/[\p{L}\p{N}]+.$/u, "") : line;
    for (const [word] of whole.slice(start).matchAll(WORD)) {
      const parts = word.toLowerCase().split(/[-\u2010]/);
      parts.forEach((part, index) => {
        if (index) add(`${parts[index - 1]}-${part}`);
      });
      if (parts.length === 1) add(parts[0]);
    }
  }
  return counts;
}

/**
 * Add the next line to a text. "represen-" and "tation" are one word, but "chain-of-" and "thought"
 * keep their hyphen: the rest of the paper shows which is meant, and failing that the word itself.
 */
export function joinLine(text: string, line: string, words?: WordCounts): string {
  const broken = BROKEN.exec(text);
  const right = OPENS.exec(line)?.[0];
  // "pre- and post-training" is not a broken word.
  if (!broken || !right || /^(?:and|or|to|nor)$/.test(right)) return `${text} ${line}`;
  const [, , before, left, mark] = broken;
  const whole = words?.get(`${left}${right}`.toLowerCase()) ?? 0;
  const apart = words?.get(`${left}-${right}`.toLowerCase()) ?? 0;
  const used = (part: string) => part.length > 3 && !!words?.get(part.toLowerCase());
  const compound =
    before !== "" ||
    /^-/.test(line.slice(right.length)) ||
    // "GPT-3", "BERT-based", "Kullback-Leibler", "self-attention"
    !/\p{Ll}$/u.test(left) ||
    !/^\p{Ll}/u.test(right) ||
    /^(?:self|well)$/i.test(left) ||
    /^(?:based|aware|free|level|specific|style|wise)$/.test(right) ||
    // "high-resolution", where the paper has both words on their own
    (used(left) && used(right) && !/^(?:fully|take|taken|where|works|back)$/.test(right)) ||
    // "heavily-engineered"
    (/[a-z]{3}ly$/i.test(left) && /ed$/.test(right));
  const keep = mark !== "\u00ad" && (whole === apart ? compound : apart > whole);
  return `${text.slice(0, -1)}${keep ? "-" : ""}${line}`;
}
