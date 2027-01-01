/**
 * Finding the notes that matter among hundreds: filters that combine, one search for words and
 * meaning, and the notes that go with what is being written. It all runs in the browser; no AI
 * service is asked.
 */
import type { HighlightColor, ReaderNote } from "./api";
import { closeness, type WordMeanings } from "./word-meanings";

/** A margin note, a highlight with a note on it, or a highlight alone. */
export type NoteKind = "margin" | "annotation" | "highlight";
export const NOTE_KINDS: Array<{ value: NoteKind; label: string; title?: string }> = [
  { value: "margin", label: "Margin notes" },
  { value: "annotation", label: "Annotations", title: "Highlights with a note on them" },
  { value: "highlight", label: "Highlights", title: "Highlights without a note" },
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

export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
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

/** How well a note goes with a text: 0.3 and up is a good match, and near 0 is none. */
const GOOD = 0.3;
const FAIR = 0.22;
/** A meaning less like the text than this, as it stands, is no reason to list a note that only may fit. */
const ALIKE = 0.3;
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
  const found = new Set(exact);
  const match = matcher(notes, meanings)(q);
  const close = notes
    .map((note, index) => ({ note, score: match[index].score }))
    .filter(({ note, score }) => score >= FAIR && !found.has(note))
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
  /** Whether it goes well with the writing, or only may. */
  good: boolean;
}

// Worked out once for each note and kept while the note exists.
const wordsOfNotes = new WeakMap<ReaderNote, Map<string, string>>();
function wordsOf(note: ReaderNote): Map<string, string> {
  let words = wordsOfNotes.get(note);
  if (!words) wordsOfNotes.set(note, (words = keyWords(`${note.quote} ${note.text} ${note.tags.join(" ")}`)));
  return words;
}
/** The passage and what the reader wrote on it have a meaning each: a short remark is not lost in a long quote. */
const meaningsOfNotes = new WeakMap<ReaderNote, Float32Array[]>();
function meaningsOf(note: ReaderNote, meanings: WordMeanings): Float32Array[] {
  let vectors = meaningsOfNotes.get(note);
  if (!vectors) {
    vectors = [note.quote, note.text].filter((text) => text.trim()).map(meanings.vector);
    meaningsOfNotes.set(note, vectors);
  }
  return vectors;
}

interface Match {
  score: number;
  /** The stems it shares with the text, the rarest among the notes first. */
  shared: string[];
}

/**
 * Compares texts with the notes. Notes on one subject all sound alike, so what they have in common
 * is taken off first: a word counts for more the fewer of them have it, and a meaning counts by how
 * it differs from their average.
 */
function matcher(notes: ReaderNote[], meanings: WordMeanings | null): (text: string) => Match[] {
  const words = notes.map(wordsOf);
  const notesWith = new Map<string, number>();
  for (const own of words) for (const root of own.keys()) notesWith.set(root, (notesWith.get(root) ?? 0) + 1);
  const rarity = (root: string) => Math.log(1 + notes.length / (notesWith.get(root) ?? 0.5)) ** 2;
  const weight = (roots: Iterable<string>) => [...roots].reduce((sum, root) => sum + rarity(root), 0);
  const weights = words.map((own) => weight(own.keys()));
  const vectors = meanings && notes.map((note) => meaningsOf(note, meanings));
  // A few notes say little about what is usual.
  const usual = vectors && average(vectors.flat(), notes.length / (notes.length + 2));
  const apart = (vector: Float32Array) => (usual ? unit(vector.map((value, i) => value - usual[i])) : vector);
  const own = vectors?.map((each) => each.map((vector) => ({ vector, apart: apart(vector) })));
  return (text) => {
    const wanted = keyWords(text);
    const whole = weight(wanted.keys());
    const meaning = meanings?.vector(text);
    // All zeros when it has no known word.
    const about = meaning?.some(Boolean) ? apart(meaning) : null;
    return notes.map((_, index) => {
      const shared = [...wanted.keys()].filter((root) => words[index].has(root)).sort((a, b) => rarity(b) - rarity(a));
      const alike = shared.length ? weight(shared) / Math.sqrt(whole * weights[index]) : 0;
      let near = 0;
      let plain = 0;
      if (meaning && about && own) {
        for (const each of own[index]) {
          near = Math.max(near, closeness(about, each.apart));
          plain = Math.max(plain, closeness(meaning, each.vector));
        }
      }
      const score = alike + near;
      return { score: score >= GOOD || shared.length || plain >= ALIKE ? score : 0, shared };
    });
  };
}

/**
 * The notes that go with what is being written: the selected words, or else the paragraph. A note is
 * only listed for these; the section's heading and the research question just help to order them, as
 * every note of a research has something to do with its question. Empty when nothing is close enough,
 * rather than padded with the least bad.
 */
export function relevantNotes(notes: ReaderNote[], writing: Writing, meanings: WordMeanings | null, most = MOST_CLOSE): RelevantNote[] {
  const [said, ...around] = [writing.selection, writing.paragraph, writing.heading, writing.question].filter((text) => text.trim());
  if (!said) return [];
  const match = matcher(notes, meanings);
  const wanted = keyWords(said);
  const context = match(around.slice(writing.selection ? 1 : 0).join(" "));
  // A long paragraph makes more than one point, and a note may go with any of them.
  const points = [said, ...sentences(said)].map(match);
  return notes
    .map((note, index) => {
      const score = Math.max(...points.map((matches) => matches[index].score));
      return { note, good: score >= GOOD, score, order: score + 0.1 * context[index].score, shared: points[0][index].shared };
    })
    .filter(({ score }) => score >= FAIR)
    .sort((a, b) => Number(b.good) - Number(a.good) || b.order - a.order || b.note.created_at.localeCompare(a.note.created_at))
    .slice(0, most)
    .map(({ note, good, shared }) => ({ note, good, shared: shared.slice(0, 4).map((root) => wanted.get(root)!) }));
}

/** The sentences of a text with more than one, without those too short to say what they are about. */
function sentences(text: string): string[] {
  const found = text.split(/(?<=[.!?])\s+(?=\p{Lu})/u);
  return found.length > 1 ? found.filter((sentence) => keyWords(sentence).size >= 4) : [];
}

/** The average of some vectors, times `share`. */
function average(vectors: Float32Array[], share: number): Float32Array | null {
  if (!vectors.length) return null;
  const sum = new Float32Array(vectors[0].length);
  for (const vector of vectors) vector.forEach((value, i) => (sum[i] += (value * share) / vectors.length));
  return sum;
}

function unit(vector: Float32Array): Float32Array {
  const length = Math.hypot(...vector);
  return length ? vector.map((value) => value / length) : vector;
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

/** A tag as it is kept: single spaces, no # before it, and not too long. */
export const tidyTag = (text: string) => text.trim().replace(/^#+/, "").trim().replace(/\s+/g, " ").slice(0, 40).trim();

/** The tags to offer: those set up in Settings in their order, then the others in use. */
export function offeredTags(setUp: string[], notes: ReadonlyArray<{ tags: string[] }>): string[] {
  const used = countTags(notes).map(([tag]) => tag);
  return [...setUp, ...used.filter((tag) => !setUp.some((own) => sameTag(own, tag)))];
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
