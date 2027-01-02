/** What a list in a notebook can have besides its headings: figures, tables, and abbreviations. */
import type { JSONContent } from "@tiptap/core";

export const LISTS = { headings: "Contents", figures: "Figures", tables: "Tables", abbreviations: "Abbreviations" } as const;
export type ListOf = keyof typeof LISTS;
export const listOf = (held: unknown): ListOf => (Object.hasOwn(LISTS, String(held)) ? (held as ListOf) : "headings");

const SHORT = /\(([A-Z0-9][\p{L}\p{N}-]{1,11})s?\)/gu;

/**
 * "randomized controlled trial (RCT)": the words before the brackets whose letters, read from the
 * end, give the short form, the first of them at the start of a word (Schwartz and Hearst, 2003).
 */
export function longForm(before: string, short: string): string | null {
  const letters = [...short.toLowerCase()].filter((letter) => /[\p{L}\p{N}]/u.test(letter));
  const words = before.trimEnd().split(/\s+/).slice(-Math.min(letters.length + 5, letters.length * 2));
  const text = words.join(" ");
  const low = text.toLowerCase();
  let at = low.length;
  for (let index = letters.length - 1; index >= 0; index -= 1) {
    do at -= 1;
    while (at >= 0 && (low[at] !== letters[index] || (index === 0 && at > 0 && /[\p{L}\p{N}]/u.test(low[at - 1]))));
    if (at < 0) return null;
  }
  const found = text.slice(at).replace(/^[("“‘]+/, "");
  return found.length > short.length && !/[.!?;:]\s/.test(found) ? found : null;
}

/** The abbreviations that are spelled out in these paragraphs, by the alphabet. */
export function abbreviationsIn(paragraphs: Iterable<string>): Array<{ short: string; long: string }> {
  const found = new Map<string, string>();
  for (const words of paragraphs)
    for (const match of words.matchAll(SHORT)) {
      const short = match[1].replace(/s$/, (end) => (/[a-z]/.test(match[1].slice(0, -1)) ? end : ""));
      if (found.has(short) || (short.match(/\p{Lu}/gu)?.length ?? 0) < 2) continue;
      const long = longForm(words.slice(0, match.index), short);
      if (long) found.set(short, long);
    }
  return [...found].map(([short, long]) => ({ short, long })).sort((a, b) => a.short.localeCompare(b.short, "en"));
}

/** The words of each paragraph of a document. */
export function* paragraphsOf(node: JSONContent): Generator<string> {
  if (node.content?.some(({ type }) => type === "text")) yield node.content.map((child) => (child.type === "text" ? (child.text ?? "") : " ")).join("");
  else for (const child of node.content ?? []) yield* paragraphsOf(child);
}
