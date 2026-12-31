/**
 * How close two texts are in meaning, worked out in the browser: "drug" is near "medication". Every
 * word piece has a list of numbers (public/meaning, from MinishLab's potion-base-8M) and a text is
 * their average. It is a table, not an AI model that is asked something: it costs nothing, and what
 * is compared never leaves the page. See scripts/build-word-meanings.mjs.
 */

export interface WordMeanings {
  /** What a text is about, as a vector of length 1; all zeros when it has no known word. */
  vector: (text: string) => Float32Array;
}

const SIZE = 128;
const LONGEST = 100;

export function readMeanings(words: string, table: ArrayBuffer): WordMeanings {
  const ids = new Map(words.split("\n").map((word, id) => [word, id]));
  const scales = new Float32Array(table, 0, ids.size);
  const values = new Int8Array(table, ids.size * 4);
  /** A word cut into the longest pieces that are known, as BERT does it. */
  const pieces = (word: string): number[] => {
    if (word.length > LONGEST) return [];
    const found: number[] = [];
    for (let start = 0; start < word.length; ) {
      let end = word.length;
      let id: number | undefined;
      while (end > start && (id = ids.get((start ? "##" : "") + word.slice(start, end))) === undefined) end -= 1;
      if (id === undefined) return [];
      found.push(id);
      start = end;
    }
    return found;
  };
  return {
    vector(text) {
      const sum = new Float32Array(SIZE);
      const plain = text.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
      for (const [word] of plain.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)) {
        for (const id of pieces(word)) for (let i = 0; i < SIZE; i++) sum[i] += values[id * SIZE + i] * scales[id];
      }
      const length = Math.hypot(...sum);
      return length ? sum.map((value) => value / length) : sum;
    },
  };
}

/** From -1 to 1. Texts about unrelated things are near 0. */
export function closeness(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

let loading: Promise<WordMeanings> | null = null;

/** The table is 4 MB, so it is fetched when notes are first searched, and then kept. */
export function loadMeanings(): Promise<WordMeanings> {
  loading ??= (async () => {
    const [words, table] = await Promise.all(
      ["words.txt", "vectors.bin"].map(async (file) => {
        const response = await fetch(`/meaning/${file}`);
        if (!response.ok) throw new Error("The table of word meanings could not be loaded.");
        return response;
      }),
    );
    return readMeanings(await words.text(), await table.arrayBuffer());
  })();
  loading.catch(() => (loading = null)); // tried again at the next search
  return loading;
}
