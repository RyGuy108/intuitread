import { describe, expect, it } from "vitest";

import { cleanText, wordAround } from "./page-selection";

describe("cleanText", () => {
  it("rejoins words hyphenated across lines and collapses whitespace", () => {
    expect(cleanText("the sec-\nond line\n  and  more ")).toBe("the second line and more");
  });
});

describe("wordAround", () => {
  const word = (text: string, offset: number) => text.slice(...wordAround(text, offset));

  it("finds the whole word at either edge or inside it", () => {
    for (const offset of [3, 5, 10]) expect(word("We propose a", offset)).toBe("propose");
  });

  it("is empty between words", () => {
    expect(word("a  , b", 2)).toBe("");
  });
});
