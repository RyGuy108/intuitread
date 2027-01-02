import { describe, expect, it } from "vitest";

import { PAPER_OUTLINES, SYMBOLS, wordsBySection } from "./notebook-writing-tools";

const text = (words: string) => [{ type: "text", text: words }];
const heading = (level: number, words: string) => ({ type: "heading", attrs: { level }, content: text(words) });
const para = (words: string) => ({ type: "paragraph", content: text(words) });

describe("wordsBySection", () => {
  it("counts a section with the ones inside it", () => {
    const found = wordsBySection({ type: "doc", content: [para("one two"), heading(1, "Methods"), para("a b c"), heading(2, "Data"), para("d e"), heading(1, "Results"), para("f")] });
    expect(found.sections).toEqual([
      { title: null, depth: 0, words: 2, limit: 0, block: -1 },
      { title: "Methods", depth: 0, words: 5, limit: 0, block: 1 },
      { title: "Data", depth: 1, words: 2, limit: 0, block: 3 },
      { title: "Results", depth: 0, words: 1, limit: 0, block: 5 },
    ]);
  });

  it("counts characters with and without spaces", () => {
    const { words, characters, letters } = wordsBySection({ type: "doc", content: [para("ab cd 𝛼")] });
    expect([words, characters, letters]).toEqual([3, 7, 5]);
  });
});

describe("the lists to choose from", () => {
  it("has each character once, with a name", () => {
    const all = SYMBOLS.flatMap(({ signs }) => signs);
    expect(new Set(all.map(([sign]) => sign)).size).toBe(all.length);
    expect(all.every(([sign, name]) => [...sign].length === 1 && name.length > 1)).toBe(true);
  });

  it("starts every outline with a main heading", () => {
    expect(PAPER_OUTLINES.every(({ headings }) => headings[0][0] === 1)).toBe(true);
  });
});
