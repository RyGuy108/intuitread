/** Finding a source for a sentence in a note, and putting the citation after it. */

export interface NoteClaim {
  /** The sentence as it stands in the note. */
  text: string;
  start: number;
  end: number;
}

/** What is selected, or else the sentence that the caret is in or has just passed. */
export function claimAt(value: string, start: number, end: number): NoteClaim | null {
  let from = start;
  let to = end;
  if (start === end) {
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineBreak = value.indexOf("\n", start);
    const line = value.slice(lineStart, lineBreak === -1 ? undefined : lineBreak);
    const caret = start - lineStart;
    from = lineStart;
    to = lineStart + line.length;
    // A sentence ends at a mark with a space after it, and before a capital, a number or a bracket.
    for (const mark of line.matchAll(/(?<!\b(?:al|e\.g|i\.e|cf|vs|Fig|Eq|Sec|No|Dr))[.!?]["”’)]*\s+(?=[\p{Lu}\p{N}["“(])/gu)) {
      const next = mark.index + mark[0].length;
      if (next < caret || (next === caret && caret < line.trimEnd().length)) from = lineStart + next;
      else {
        to = lineStart + mark.index + mark[0].trimEnd().length;
        break;
      }
    }
  }
  const raw = value.slice(from, to);
  const text = raw.trim();
  if (!/\p{L}{2}/u.test(text)) return null;
  from += raw.length - raw.trimStart().length;
  return { text, start: from, end: from + text.length };
}

/** The words to look for: without the marks of Markdown and the citations that are there already. */
export const claimWords = (text: string): string =>
  text
    .replace(/\[\[[^\]|]*\|\([^\]]*\)\]\]/g, " ")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/^\s*(?:[-*+>]|\d+\.|#+)\s+/, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 5_000);

/** The note with the citation at the end of the sentence, before its full stop and after any
 * citation that is there. The note may have changed since: the sentence is looked for again. */
export function insertCitation(value: string, claim: NoteClaim, citation: string): { value: string; caret: number; claim: NoteClaim } {
  const start = value.slice(claim.start, claim.end) === claim.text ? claim.start : value.indexOf(claim.text);
  let at = start === -1 ? value.trimEnd().length : start + claim.text.length;
  if (start !== -1) at -= /[.!?,;:]*$/.exec(claim.text)![0].length;
  at += /^(?:\s*\[\[[^\]|]*\|\([^\]]*\)\]\])*/.exec(value.slice(at))![0].length;
  const added = `${at > 0 && !/\s/.test(value[at - 1]) ? " " : ""}${citation}`;
  const next = value.slice(0, at) + added + value.slice(at);
  if (start === -1) return { value: next, caret: at + added.length, claim };
  const end = Math.max(start + claim.text.length, at) + added.length;
  return { value: next, caret: at + added.length, claim: { text: next.slice(start, end), start, end } };
}
