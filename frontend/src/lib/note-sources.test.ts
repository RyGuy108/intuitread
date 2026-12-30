import { describe, expect, it } from "vitest";

import { claimAt, claimWords, insertCitation } from "./note-sources";
import { resolveWikiTarget, wikiCitation, wikiPage } from "./wikilinks";

const CITE = "[[Sparse Attention#3|(Smith, 2020, p. 3)]]";
const NOTE = "Intro line.\nSparse attention is fast. It was shown by Smith et al. In 2020 it won. Last one";

const at = (words: string) => claimAt(NOTE, NOTE.indexOf(words) + 3, NOTE.indexOf(words) + 3)?.text;

describe("claimAt", () => {
  it("takes the sentence the caret is in", () => {
    expect(at("Sparse")).toBe("Sparse attention is fast.");
    expect(at("shown")).toBe("It was shown by Smith et al. In 2020 it won.");
    expect(claimAt(NOTE, NOTE.length, NOTE.length)?.text).toBe("Last one");
    expect(claimAt("One. Two. ", 10, 10)?.text).toBe("Two.");
  });

  it("takes what is selected, without the space around it", () => {
    const start = NOTE.indexOf(" attention is");
    expect(claimAt(NOTE, start, start + 14)).toEqual({ text: "attention is", start: start + 1, end: start + 13 });
  });

  it("has nothing to look for in an empty note", () => {
    expect(claimAt("", 0, 0)).toBeNull();
    expect(claimAt("Text.\n\n", 7, 7)).toBeNull();
  });
});

describe("claimWords", () => {
  it("leaves out Markdown and the citations that are there", () => {
    expect(claimWords(`- **Sparse** [[Attention|attention]] is fast ${CITE}.`)).toBe("Sparse attention is fast .");
  });
});

describe("insertCitation", () => {
  it("goes before the full stop, and after a citation that is there", () => {
    const claim = claimAt(NOTE, 15, 15)!;
    const once = insertCitation(NOTE, claim, CITE);
    expect(once.value).toContain(`Sparse attention is fast ${CITE}. It was`);
    expect(once.value.slice(0, once.caret).endsWith(CITE)).toBe(true);
    const other = "[[paper:b|(Lee, 2021)]]";
    expect(insertCitation(once.value, once.claim, other).value).toContain(`fast ${CITE} ${other}. It was`);
  });

  it("finds the sentence again when the note has changed", () => {
    const claim = claimAt(NOTE, 15, 15)!;
    expect(insertCitation(`New. ${NOTE}`, claim, CITE).value).toContain(`fast ${CITE}. It was`);
    expect(insertCitation("Rewritten.", claim, CITE).value).toBe(`Rewritten. ${CITE}`);
  });
});

describe("a citation as a link", () => {
  it("names the paper and its page", () => {
    const paper = { id: "a", title: "Sparse Attention" };
    expect(wikiCitation(paper, 3, "(Smith, 2020, p. 3)")).toBe(CITE);
    expect(wikiCitation(paper, null, "(Smith)")).toBe("[[Sparse Attention|(Smith)]]");
    expect(wikiCitation({ id: "b", title: "C# [draft]" }, 2, "(Lee)")).toBe("[[paper:b#2|(Lee)]]");
    const papers = [paper, { id: "c", title: "Paper #3" }];
    expect(["Sparse Attention#3", "paper:a#3", "Paper #3", "Other#3"].map((target) => resolveWikiTarget(target, papers))).toEqual(["a", "a", "c", null]);
    expect([wikiPage("Sparse Attention#3"), wikiPage("paper:a")]).toEqual([3, null]);
  });
});
