import { describe, expect, it } from "vitest";

import { blockAt, inkBlocks, inkGrid } from "./regions";
import { isProse, numberedEquation, outlineFromBlocks, structurePage, type RawItem } from "./structure";

function line(str: string, top: number, height = 10, left = 72): RawItem {
  return { str, left, top, width: str.length * height * 0.5, height };
}

describe("structurePage", () => {
  const items = [
    line("Sparse Attention for Long Documents", 60, 18),
    line("1 Introduction", 120, 12),
    line("Transformers struggle with long inputs because atten-", 140),
    line("tion cost grows quadratically with the sequence length.", 152),
    line("L = \u2211", 176, 12, 200),
    line("\u03b1 x + \u03b2 (1)", 190, 10, 210),
    line("We propose a sparse pattern that attends to local windows.", 208),
    line("7", 760),
  ];
  const blocks = structurePage(items);

  it("finds the title, a heading, prose and an equation", () => {
    expect(blocks.map((b) => b.kind)).toEqual(["title", "heading", "paragraph", "equation", "paragraph"]);
  });

  it("joins hyphenated line breaks and drops page numbers", () => {
    expect(blocks[2].text).toContain("because attention cost");
    expect(blocks.some((b) => b.text === "7")).toBe(false);
  });

  it("builds an outline from headings", () => {
    expect(outlineFromBlocks([blocks])).toEqual([{ title: "1 Introduction", page: 1, level: 1 }]);
    expect(blocks[3].text).toBe("L = \u2211 \u03b1 x + \u03b2 (1)");
  });

  it("tells prose from math", () => {
    expect(isProse(blocks[2].text)).toBe(true);
    expect(isProse("Short line.")).toBe(false);
    expect(isProse("We study how the sparse attention pattern behaves when documents grow very long in practice.")).toBe(true);
    expect(isProse("f(x) = \u2211 \u03b1_i x_i + \u03b2 = 0")).toBe(false);
  });
});

describe("regions", () => {
  it("groups nearby ink and finds the block under a point", () => {
    const width = 40;
    const height = 40;
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
    const paint = (x: number, y: number) => pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
    for (let x = 2; x < 12; x += 1) paint(x, 4); // one stroke
    for (let x = 2; x < 12; x += 1) paint(x, 7); // close stroke, same block
    for (let x = 25; x < 35; x += 1) paint(x, 30); // far away
    const grid = inkGrid(pixels, width, height, 2, 1);
    const blocks = inkBlocks(grid, 1, 2);
    expect(blocks).toHaveLength(2);
    expect(blockAt(blocks, 5, 5, 3)).toEqual({ left: 2, top: 4, right: 12, bottom: 8 });
    expect(blockAt(blocks, 20, 20, 3)).toBeNull();
  });
});

describe("numbered equations written with words", () => {
  it("are split from the prose that follows and read as equations", () => {
    const blocks = structurePage([
      line("Each token attends to the tokens on either side of it. The output is", 100),
      line("Attn(Q, K, V) = softmax(QK / d + M) V (1)", 114, 10, 90),
      line("where M is a mask that is zero inside the window and minus infinity outside.", 128),
    ]);
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "equation", "paragraph"]);
  });

  it("leave prose that ends in a reference alone", () => {
    expect(numberedEquation("the loss L = 0 is reached, as in Eq. (3)")).toBe(false);
    expect(numberedEquation("L = x + y (3)")).toBe(true);
  });
});
