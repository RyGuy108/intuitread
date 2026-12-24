import { describe, expect, it } from "vitest";

import { pageLabel, quotesInBlock, quotesNotShown, shownQuote } from "./quotes";

describe("quotes", () => {
  it("names one page or the range a quote covers", () => {
    expect(pageLabel({ quote: "", page_number: 6 })).toBe("p. 6");
    expect(pageLabel({ quote: "", page_number: 6, page_end: 7 })).toBe("pp. 6–7");
  });

  it("marks a quote that is only part of a sentence", () => {
    expect(shownQuote("Attention is fast.")).toBe("Attention is fast.");
    expect(shownQuote("Is it fast?”")).toBe("Is it fast?”");
    expect(shownQuote("faster than recurrent layers when the sequence")).toBe(
      "… faster than recurrent layers when the sequence …",
    );
  });

  const fast = { quote: "Self-attention layers are faster than recurrent layers when n < d.", page_number: 6 };
  const deep = { quote: "A recurrent layer requires O(n) sequential operations.", page_number: 6 };

  it("lists only the quotes an answer does not write out itself", () => {
    const answer = `It depends.\n\n> "self-attention layers are **faster** than\n> recurrent layers" (p. 6)\n\nSo yes.`;
    expect(quotesNotShown(answer, [fast, deep])).toEqual([deep]);
    expect(quotesNotShown("It depends.", [fast, deep])).toEqual([fast, deep]);
    expect(quotesNotShown(`> ${fast.quote}\n\nand\n\n> ${deep.quote}`, [fast, deep])).toEqual([]);
  });

  it("leaves alone a block that says more than the quote", () => {
    expect(quotesInBlock(`${fast.quote} ${deep.quote}`, [fast, deep])).toEqual([fast, deep]);
    expect(quotesInBlock(`${fast.quote} This holds for short sentences only.`, [fast])).toEqual([]);
    expect(quotesInBlock("n < d", [fast])).toEqual([]);
  });
});
