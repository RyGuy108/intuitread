/**
 * Finding the notes that matter among hundreds: filters that combine, one search for words and
 * meaning, and the notes that go with what is being written. It all runs in the browser; no AI
 * service is asked.
 */
import type { HighlightColor, ReaderNote } from "./api";
import { closeness, type WordMeanings } from "./word-meanings";

/** A margin note, a highlight with a note on it, or a highlight alone. */
export type NoteKind = "margin" | "annotation" | "highlight";
export const NOTE_KINDS: Array<{ value: NoteKind; label: string }> = [
  { value: "margin", label: "Margin notes" },
  { value: "annotation", label: "Annotations" },
  { value: "highlight", label: "Highlights" },
];
export const kindOf = (note: ReaderNote): NoteKind => (note.kind === "margin" ? "margin" : note.text.trim() ? "annotation" : "highlight");

/** Choices of one sort widen each other; different sorts narrow the list down together. */
export interface NoteFilter {
  papers: string[];
  folders: string[];
  kinds: NoteKind[];
  colors: HighlightColor[];
  tags: string[];
  used: "any" | "unused" | "used";
  /** Made in the last so many days; 0 for any time. */
  days: number;
  sort: "newest" | "oldest" | "paper";
}

export const NO_FILTER: NoteFilter = { papers: [], folders: [], kinds: [], colors: [], tags: [], used: "any", days: 0, sort: "newest" };

export interface NotePaper {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  folder_id: string | null;
}

export interface NoteContext {
  papers: ReadonlyMap<string, NotePaper>;
  folders: ReadonlyArray<{ id: string; parent_id: string | null }>;
  used: ReadonlySet<string>;
  now: number;
}

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The notes folder by folder, in the order of `folders`, and within each as they were. */
export function byFolder(notes: ReaderNote[], papers: NoteContext["papers"], folders: readonly string[]): ReaderNote[] {
  const rank = new Map(folders.map((id, index) => [id, index]));
  const at = (note: ReaderNote) => rank.get(papers.get(note.paper_id)?.folder_id ?? "") ?? folders.length;
  return [...notes].sort((a, b) => at(a) - at(b));
}

/** A filter without the papers and folders that are not among `folders`: nothing of theirs is listed. */
export function within(filter: NoteFilter, papers: NoteContext["papers"], folders: ReadonlySet<string | null>): NoteFilter {
  return {
    ...filter,
    papers: filter.papers.filter((id) => papers.has(id) && folders.has(papers.get(id)!.folder_id)),
    folders: filter.folders.filter((id) => folders.has(id)),
  };
}

/** A folder and everything under it. */
export function folderTree(id: string, folders: NoteContext["folders"]): Set<string> {
  const inside = new Set([id]);
  for (let grown = true; grown; ) {
    grown = false;
    for (const folder of folders) {
      if (folder.parent_id && inside.has(folder.parent_id) && !inside.has(folder.id)) {
        inside.add(folder.id);
        grown = true;
      }
    }
  }
  return inside;
}

export function filterNotes(notes: ReaderNote[], filter: NoteFilter, context: NoteContext): ReaderNote[] {
  const inFolders = new Set(filter.folders.flatMap((id) => [...folderTree(id, context.folders)]));
  const anySource = !filter.papers.length && !filter.folders.length;
  const since = filter.days ? context.now - filter.days * 86_400_000 : 0;
  const found = notes.filter((note) => {
    const id = note.paper_id;
    const folder = context.papers.get(id)?.folder_id;
    if (!anySource && !filter.papers.includes(id) && !(folder && inFolders.has(folder))) return false;
    if (filter.kinds.length && !filter.kinds.includes(kindOf(note))) return false;
    if (filter.colors.length && (!note.color || !filter.colors.includes(note.color))) return false;
    if (filter.tags.length && !note.tags.some((tag) => filter.tags.some((wanted) => sameTag(tag, wanted)))) return false;
    if (filter.used !== "any" && context.used.has(note.id) !== (filter.used === "used")) return false;
    return !since || Date.parse(note.created_at) >= since;
  });
  return sortNotes(found, filter.sort, context);
}

function sortNotes(notes: ReaderNote[], sort: NoteFilter["sort"], context: NoteContext): ReaderNote[] {
  const newest = (a: ReaderNote, b: ReaderNote) => b.created_at.localeCompare(a.created_at);
  const title = (note: ReaderNote) => context.papers.get(note.paper_id)?.title ?? "";
  return [...notes].sort(
    sort === "newest"
      ? newest
      : sort === "oldest"
        ? (a, b) => newest(b, a)
        : (a, b) => title(a).localeCompare(title(b)) || a.paper_id.localeCompare(b.paper_id) || a.page_number - b.page_number || newest(b, a),
  );
}

// Meanings are worked out once for each text and kept while the note exists.
const vectors = new WeakMap<ReaderNote, Float32Array>();
function meaningOf(note: ReaderNote, meanings: WordMeanings): Float32Array {
  let vector = vectors.get(note);
  if (!vector) vectors.set(note, (vector = meanings.vector(`${note.text} ${note.tags.join(" ")} ${note.quote}`)));
  return vector;
}

/** Below this, texts are as close as any two sentences of papers are. */
const CLOSE = 0.3;
const MOST_CLOSE = 12;

export interface NoteSearch {
  /** The notes that have every word, in the order given. */
  exact: ReaderNote[];
  /** Notes that say something close in other words, the closest first. */
  close: ReaderNote[];
}

/** One search for both: the words themselves, and what they mean. */
export function searchNotes(notes: ReaderNote[], q: string, papers: NoteContext["papers"], meanings: WordMeanings | null): NoteSearch {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return { exact: notes, close: [] };
  const has = (note: ReaderNote) => {
    const paper = papers.get(note.paper_id);
    const text = fold([note.quote, note.text, ...note.tags, paper?.title, ...(paper?.authors ?? []), paper?.year].join(" "));
    return words.every((word) => text.includes(word));
  };
  const exact = notes.filter(has);
  // Two letters mean nothing yet.
  if (!meanings || q.trim().length < 3) return { exact, close: [] };
  const wanted = meanings.vector(q);
  const found = new Set(exact);
  const close = notes
    .filter((note) => !found.has(note))
    .map((note) => ({ note, score: closeness(wanted, meaningOf(note, meanings)) }))
    .filter(({ score }) => score >= CLOSE)
    .sort((a, b) => b.score - a.score)
    .slice(0, MOST_CLOSE)
    .map(({ note }) => note);
  return { exact, close };
}

const COMMON = new Set(
  (
    "about above after again also although among and another any are because been before being between both but can cannot could did does " +
    "doing down during each either et al even few for from further had has have having here how however in into is it its itself just less " +
    "many may might more most much must nor not now of off on once only or other our out over own paper papers same should show shows since so some " +
    "such than that the their them then there these they this those through thus to too under until up upon use used uses using very via was we " +
    "were what when where whether which while who whom why will with within without would you your"
  ).split(" "),
);

const stem = (word: string) => (word.length > 5 ? word.replace(/(?:ations?|ings?|ied|ies|ed|es|s|ly|e)$/, "") : word.replace(/s$/, ""));

/** The words that say what a text is about, by their stem: "models" and "modeling" meet. */
export function keyWords(text: string): Map<string, string> {
  const words = new Map<string, string>();
  for (const word of fold(text).split(/[^\p{L}\p{N}]+/u)) {
    if (word.length > 2 && !COMMON.has(word) && !/^\d+$/.test(word) && !words.has(stem(word))) words.set(stem(word), word);
  }
  return words;
}

/** A text in pieces, with those of its words marked that say what is looked for. */
export function markShared(text: string, wanted: ReadonlyMap<string, string>): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  for (const piece of text.split(/([\p{L}\p{M}\p{N}]+)/u)) {
    const hit = [...keyWords(piece).keys()].some((root) => wanted.has(root));
    const last = parts.at(-1);
    if (last && last.hit === hit) last.text += piece;
    else if (piece) parts.push({ text: piece, hit });
  }
  return parts;
}

/** What the writer is busy with, for finding the notes that go with it. */
export interface Writing {
  selection: string;
  paragraph: string;
  heading: string;
  question: string;
}

export const NOTHING_WRITTEN: Writing = { selection: "", paragraph: "", heading: "", question: "" };

export interface RelevantNote {
  note: ReaderNote;
  /** Words it has in common with the writing, for the reader to see why it is here. */
  shared: string[];
}

/**
 * The notes that go with what is being written: the selected words, or else the paragraph, with the
 * section's heading and the research question counting for less. Shared words and a close meaning
 * count alike. Empty when nothing is close enough, rather than padded with the least bad.
 */
export function relevantNotes(notes: ReaderNote[], writing: Writing, meanings: WordMeanings | null, most = MOST_CLOSE): RelevantNote[] {
  const parts = (writing.selection ? [[writing.selection, 1]] : [[writing.paragraph, 1], [writing.heading, 0.4], [writing.question, 0.25]]) as Array<[string, number]>;
  const weights = new Map<string, number>();
  const shown = new Map<string, string>();
  for (const [text, weight] of parts) {
    for (const [root, word] of keyWords(text)) {
      weights.set(root, Math.max(weights.get(root) ?? 0, weight));
      if (!shown.has(root)) shown.set(root, word);
    }
  }
  if (!weights.size) return [];
  const wanted = meanings && average(parts.filter(([text]) => text.trim()).map(([text, weight]) => [meanings.vector(text), weight]));
  const roots = notes.map((note) => keyWords(`${note.quote} ${note.text} ${note.tags.join(" ")}`));
  const notesWith = new Map<string, number>();
  for (const words of roots) for (const root of words.keys()) if (weights.has(root)) notesWith.set(root, (notesWith.get(root) ?? 0) + 1);
  const rarity = (root: string) => Math.log(1 + notes.length / (notesWith.get(root) ?? 1));
  const scored = notes.map((note, index) => {
    const shared = [...roots[index].keys()].filter((root) => weights.has(root)).sort((a, b) => rarity(b) - rarity(a));
    // A long note is not ahead just for being long.
    const words = shared.reduce((sum, root) => sum + weights.get(root)! * rarity(root), 0) / Math.sqrt(8 + roots[index].size);
    return { note, shared, words, meaning: wanted && meanings ? closeness(wanted, meaningOf(note, meanings)) : 0 };
  });
  const best = Math.max(...scored.map(({ words }) => words), 0.001);
  return scored
    .filter(({ shared, meaning }) => meaning >= CLOSE || shared.length >= 2)
    .map((each) => ({ ...each, score: each.words / best + Math.max(0, each.meaning) }))
    .sort((a, b) => b.score - a.score || b.note.created_at.localeCompare(a.note.created_at))
    .slice(0, most)
    .map(({ note, shared }) => ({ note, shared: shared.slice(0, 4).map((root) => shown.get(root)!) }));
}

function average(parts: Array<[Float32Array, number]>): Float32Array | null {
  if (!parts.length) return null;
  const sum = parts[0][0].map(() => 0);
  for (const [vector, weight] of parts) vector.forEach((value, i) => (sum[i] += value * weight));
  const length = Math.hypot(...sum);
  return length ? sum.map((value) => value / length) : null;
}

/** Every tag in use, the most used first, for picking from. */
export function countTags(notes: ReadonlyArray<{ tags: string[] }>): Array<[string, number]> {
  const counts = new Map<string, [string, number]>();
  for (const note of notes) {
    for (const tag of note.tags) {
      const known = counts.get(tag.toLowerCase());
      if (known) known[1] += 1;
      else counts.set(tag.toLowerCase(), [tag, 1]);
    }
  }
  return [...counts.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const key = (notebookId: string) => `intuitread.notebook.filter.${notebookId}`;

/** A notebook keeps the filter it was left with. */
export function readFilter(notebookId: string): NoteFilter {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key(notebookId)) ?? "{}") as Partial<NoteFilter>;
    const filter = { ...NO_FILTER, ...saved };
    for (const name of ["papers", "folders", "kinds", "colors", "tags"] as const) if (!Array.isArray(filter[name])) return NO_FILTER;
    return filter;
  } catch {
    return NO_FILTER;
  }
}

export function keepFilter(notebookId: string, filter: NoteFilter): void {
  try {
    window.localStorage.setItem(key(notebookId), JSON.stringify(filter));
  } catch {
    // storage is full or blocked: the filter lasts until the page is closed
  }
}
