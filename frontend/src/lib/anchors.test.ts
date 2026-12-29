import { describe, expect, it } from "vitest";

import { findQuote, findQuotePart, segmentBlocks } from "./anchors";

describe("findQuote", () => {
  it("ignores line breaks and hyphenation", () => {
    const hay = "We propose a sparse atten-\ntion pattern that   attends";
    const found = findQuote(hay, "sparse attention pattern");
    expect(found).not.toBeNull();
    expect(hay.slice(found![0], found![1])).toBe("sparse atten-\ntion pattern");
  });

  it("finds a quote that marks a power the PDF only draws higher", () => {
    const hay = "a strain of 1.0 × 10−21 at its peak";
    const found = findQuote(hay, "1.0 × 10^−21 at");
    expect(hay.slice(found![0], found![1])).toBe("1.0 × 10−21 at");
  });

  it("finds a quote with a power in brackets", () => {
    const hay = "at most 2k/48 other edges of {a}";
    const found = findQuote(hay, "2^{k/48} other edges of {a}");
    expect(hay.slice(found![0], found![1])).toBe("2k/48 other edges of {a}");
    expect(findQuote("at most 2^{k/48} other", "most 2k/48 other")).toEqual([3, 22]);
  });

  it("returns null when the quote is absent", () => {
    expect(findQuote("abc def", "xyz")).toBeNull();
  });
});

describe("findQuotePart", () => {
  const quote = "faster than recurrent layers when the sequence length n is smaller than the dimension d.";

  it("finds each half of a quote that runs over a page break", () => {
    const six = "It needs O(n) steps. Layers are faster than recur-\nrent layers when the sequence\n6";
    const seven = "length n is smaller than the dimension d. As a side benefit";
    const start = findQuotePart(six, quote, "start");
    const end = findQuotePart(seven, quote, "end");
    expect(six.slice(...start!)).toBe("faster than recur-\nrent layers when the sequence");
    expect(seven.slice(...end!)).toBe("length n is smaller than the dimension d.");
  });

  it("does not match a few stray letters", () => {
    expect(findQuotePart("faster cars", quote, "start")).toBeNull();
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
