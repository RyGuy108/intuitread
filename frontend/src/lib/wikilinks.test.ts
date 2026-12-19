import { describe, expect, it } from "vitest";

import { openWikiQuery, resolveWikiTarget, wikilinksToMarkdown } from "./wikilinks";

const papers = [
  { id: "a1", title: "Attention Is All You Need" },
  { id: "b2", title: "BERT" },
];

describe("wikilinks", () => {
  it("turns links into markdown with a wiki scheme", () => {
    expect(wikilinksToMarkdown("see [[BERT]] and [[paper:a1|the transformer]]")).toBe(
      "see [BERT](wiki:BERT) and [the transformer](wiki:paper%3Aa1)",
    );
  });

  it("resolves titles case-insensitively and ids", () => {
    expect(resolveWikiTarget("attention  is all you need", papers)).toBe("a1");
    expect(resolveWikiTarget("paper:b2", papers)).toBe("b2");
    expect(resolveWikiTarget("GPT-2", papers)).toBeNull();
  });

  it("finds an open [[ query at the caret", () => {
    expect(openWikiQuery("compare [[Att", 13)).toBe("Att");
    expect(openWikiQuery("compare [[Att]] now", 19)).toBeNull();
    expect(openWikiQuery("no link", 7)).toBeNull();
  });
});
