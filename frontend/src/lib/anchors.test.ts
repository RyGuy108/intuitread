import { describe, expect, it } from "vitest";

import { findQuote, segmentBlocks } from "./anchors";

describe("findQuote", () => {
  it("ignores line breaks and hyphenation", () => {
    const hay = "We propose a sparse atten-\ntion pattern that   attends";
    const found = findQuote(hay, "sparse attention pattern");
    expect(found).not.toBeNull();
    expect(hay.slice(found![0], found![1])).toBe("sparse atten-\ntion pattern");
  });

  it("returns null when the quote is absent", () => {
    expect(findQuote("abc def", "xyz")).toBeNull();
  });
});

describe("segmentBlocks", () => {
  it("marks quotes, including across blocks", () => {
    const blocks = ["Intro text here.", "Second block starts."];
    const result = segmentBlocks(blocks, [{ id: "h1", quote: "here. Second" }]);
    expect(result[0]).toEqual([{ text: "Intro text " }, { text: "here.", mark: "h1" }]);
    expect(result[1]).toEqual([{ text: "Second", mark: "h1" }, { text: " block starts." }]);
  });
});
