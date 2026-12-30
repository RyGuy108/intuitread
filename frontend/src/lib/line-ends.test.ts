import { describe, expect, it } from "vitest";

import { countWords, joinLine } from "./line-ends";
import { cleanText } from "./page-selection";
import { structurePages, type RawItem } from "./structure";

const none = countWords([]);

describe("joinLine", () => {
  it("closes up a word that only the line break split", () => {
    expect(joinLine("a learned represen-", "tation of text", none)).toBe("a learned representation of text");
  });

  it("keeps the hyphen of a compound", () => {
    expect(joinLine("with chain-of-", "thought prompting", none)).toBe("with chain-of-thought prompting");
    expect(joinLine("we use GPT-", "3 here", none)).toBe("we use GPT-3 here");
    expect(joinLine("the Kullback-", "Leibler divergence", none)).toBe("the Kullback-Leibler divergence");
    expect(joinLine("a heavily-", "engineered one", none)).toBe("a heavily-engineered one");
  });

  it("follows the paper's own spelling", () => {
    expect(joinLine("we pre-", "train it", countWords(["we pretrain and pretrain"]))).toBe("we pretrain it");
    expect(joinLine("we pre-", "train it", countWords(["how to pre-train"]))).toBe("we pre-train it");
    expect(joinLine("a high-", "resolution image", countWords(["of high quality", "the resolution"]))).toBe("a high-resolution image");
  });

  it("does not count the halves of a broken word", () => {
    const words = countWords(["the frame-", "works we use"]);
    expect([...words.keys()]).toEqual(["the", "we", "use"]);
  });

  it("leaves a hyphen that stands for a word to come", () => {
    expect(joinLine("both pre-", "and post-training", none)).toBe("both pre- and post-training");
  });
});

it("reads a caption's broken words by what other pages say", () => {
  const line = (str: string, top: number): RawItem => ({ str, left: 72, top, width: str.length * 5, height: 10 });
  const [[caption]] = structurePages([
    [line("Figure 1: Results of few-", 100), line("shot chain-of-", 112), line("thought prompts.", 124)],
    [line("We compare few-shot prompts.", 100)],
  ]);
  expect(caption.text).toBe("Figure 1: Results of few-shot chain-of-thought prompts.");
});

it("keeps a compound's hyphen in copied text", () => {
  expect(cleanText("chain-of-\nthought is a rep-\nresentation")).toBe("chain-of-thought is a representation");
});
