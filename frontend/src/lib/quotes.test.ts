import { describe, expect, it } from "vitest";

import { pageLabel, shownQuote } from "./quotes";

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
});
