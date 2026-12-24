import type { Term } from "./api";

/** Links to the nth explained term, in Markdown that has them (see `linkTerms`). */
export const TERM_SCHEME = "term:";

/** The parts of a Markdown tree this needs. */
interface Node {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
}

/** Text in these is not prose, or leads somewhere already. */
const SKIPPED = new Set(["link", "linkReference", "inlineCode", "code", "math", "inlineMath", "heading", "html"]);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What a term is called in the text: "Byte-pair encoding (BPE)" goes by either name. One written
 * with a formula has none, as the text would show the formula and not its letters. */
export function namesOf(term: string): string[] {
  const plain = term.replace(/[*_`]/g, "").trim();
  if (/[$\\]/.test(plain)) return [];
  const both = /^(.+?)\s*\(([^()]+)\)$/.exec(plain);
  return (both ? [both[1], both[2]] : [plain]).map((name) => name.trim()).filter((name) => name.length > 1);
}

/** "RNN" is the term and "rnn" is not, but a sentence may begin with "Attention". */
const sameCase = (name: string, found: string) => !/^[^a-z]*[A-Z][^a-z]*$/.test(name) || found.startsWith(name);

export interface FoundTerm {
  /** Its place in the list of terms. */
  index: number;
  start: number;
  end: number;
}

/** Where each term first stands in a text. The longest name wins where two overlap. */
export function findTerms(text: string, terms: Term[], done = new Set<number>()): FoundTerm[] {
  const names = terms
    .flatMap(({ term }, index) => namesOf(term).map((name) => ({ name, index })))
    .sort((a, b) => b.name.length - a.name.length);
  const found: FoundTerm[] = [];
  for (const { name, index } of names) {
    if (done.has(index)) continue;
    const words = name.split(/[\s-]+/).filter(Boolean).map(escaped).join("[\\s\\-\u2010-\u2013]+");
    if (!words) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words}(?:e?s)?(?![\\p{L}\\p{N}])`, "giu");
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!sameCase(name, match[0]) || found.some((other) => start < other.end && other.start < end)) continue;
      found.push({ index, start, end });
      done.add(index);
      break;
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** A remark plugin that turns the first use of each term into a link to its explanation. */
export function linkTerms(terms: Term[]) {
  return () => (tree: Node) => {
    const done = new Set<number>();
    const visit = (parent: Node) => {
      parent.children = parent.children?.flatMap((node) => {
        if (SKIPPED.has(node.type)) return [node];
        if (node.type !== "text" || !node.value) {
          visit(node);
          return [node];
        }
        const text = node.value;
        const parts: Node[] = [];
        let from = 0;
        for (const { index, start, end } of findTerms(text, terms, done)) {
          if (start > from) parts.push({ type: "text", value: text.slice(from, start) });
          parts.push({ type: "link", url: `${TERM_SCHEME}${index}`, children: [{ type: "text", value: text.slice(start, end) }] });
          from = end;
        }
        if (from < text.length) parts.push({ type: "text", value: text.slice(from) });
        return parts;
      });
    };
    visit(tree);
  };
}

/** Two lists as one, each term once; the first list's explanation is kept. */
export function mergeTerms(first: Term[], second: Term[]): Term[] {
  const seen = new Set<string>();
  return [...first, ...second].filter(({ term }) => {
    const names = namesOf(term).map((name) => name.toLowerCase());
    if (!names.length) names.push(term.toLowerCase());
    if (names.some((name) => seen.has(name))) return false;
    names.forEach((name) => seen.add(name));
    return true;
  });
}

const LONGEST = 100;
const MOST_WORDS = 10;

/** Selected text as a term to look up, or null when it is too much or nothing to look up. */
export function pickedTerm(selected: string): string | null {
  const text = selected
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s.,;:!?"“”‘’'([]+|[\s.,;:!?"“”‘’'\])]+$/g, "");
  if (text.length < 2 || text.length > LONGEST || text.split(" ").length > MOST_WORDS) return null;
  return /\p{L}/u.test(text) ? text : null;
}
