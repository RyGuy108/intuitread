/** The line between the short version of a novice's explanation and the rest, as
 * backend/app/ai/prompts.py (LONGER_HEADING) asks for it. Models vary the markup around it. */
const LONGER = /^[ \t]{0,9}(?:#{1,6}[ \t]{0,9})?(?:\*\*)?[ \t]{0,9}the longer version[ \t]{0,9}[:.]?[ \t]{0,9}(?:\*\*)?[ \t]{0,9}:?[ \t]{0,9}$/im;

export interface ShortVersion {
  short: string;
  /** What "Show more" reveals; null when the explanation has no short version. */
  rest: string | null;
}

export function splitShortVersion(markdown: string): ShortVersion {
  const line = LONGER.exec(markdown);
  const short = line ? markdown.slice(0, line.index).trim() : "";
  if (!line || !short) return { short: markdown, rest: null };
  const rest = markdown.slice(line.index + line[0].length).trim();
  return rest ? { short, rest } : { short, rest: null };
}

/** The same for an explanation still being written: the heading is held back while half of it is
 * there, and `longer` says that the rest has begun. */
export function shortVersionSoFar(markdown: string): { text: string; longer: boolean } {
  const line = LONGER.exec(markdown);
  if (line && markdown.slice(0, line.index).trim()) return { text: markdown.slice(0, line.index).trim(), longer: true };
  const start = markdown.lastIndexOf("\n") + 1;
  const last = markdown.slice(start).toLowerCase();
  const heading = /^(?:#{1,6}|\*\*)\s*(.*)$/.exec(last);
  const partial = heading && "the longer version".startsWith(heading[1]);
  return { text: partial ? markdown.slice(0, start).trimEnd() : markdown, longer: false };
}
