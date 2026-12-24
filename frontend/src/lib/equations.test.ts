import { describe, expect, it } from "vitest";

import { findNumberedEquations } from "./equations";
import type { TextLine } from "./references";

const line = (text: string, left: number, right: number, top: number, height = 10): TextLine => ({ text, left, right, top, bottom: top + height, height });
const prose = (top: number, text = "We train the model on the data set and report the mean of several runs") => line(text, 108, 504, top);
/** A page of body text, so the column's edges are known. */
const body = [100, 112, 124, 136, 148, 160].map((top) => prose(top));

describe("findNumberedEquations", () => {
  it("grows from the number over the pieces of a fraction and stops at the text", () => {
    const page = [
      ...body,
      line("QK", 300, 314, 186),
      line("Attention(Q, K, V) = softmax(", 180, 298, 194),
      line("√ d", 300, 312, 202),
      line(")V", 316, 330, 194),
      line("(1)", 492, 504, 194),
      prose(230),
    ];
    const [found] = findNumberedEquations([page], [612]);
    expect(found).toMatchObject({ number: "1", page: 1, meaning: null });
    expect(found.numberBox?.left).toBeCloseTo(491);
    expect(found.box.top).toBeLessThanOrEqual(186);
    expect(found.box.bottom).toBeGreaterThanOrEqual(212);
    expect(found.box.top).toBeGreaterThan(170);
    expect(found.box.bottom).toBeLessThan(230);
  });

  it("takes along the lines that say what the symbols mean", () => {
    const page = [
      ...body,
      line("y = F(x) + x", 260, 330, 194),
      line("(2)", 492, 504, 194),
      prose(212, "where x is the input of the layers considered and F is the residual"),
      line("mapping to be learned.", 108, 220, 224),
      prose(236),
    ];
    const [found] = findNumberedEquations([page], [612]);
    expect(found.meaning?.top).toBeGreaterThan(204);
    expect(found.meaning?.bottom).toBeGreaterThanOrEqual(234);
    expect(found.meaning?.bottom).toBeLessThan(240);
  });

  it("splits the space between equations set one under the other", () => {
    const page = [
      ...body,
      line("a = b + c", 260, 330, 190),
      line("(3)", 492, 504, 190),
      line("= d + e", 270, 330, 206),
      line("(4)", 492, 504, 206),
      prose(240),
    ];
    const [first, second] = findNumberedEquations([page], [612]);
    expect([first.number, second.number]).toEqual(["3", "4"]);
    expect(first.box.bottom).toBeLessThanOrEqual(206);
    expect(second.box.top).toBeGreaterThanOrEqual(200);
  });

  it("does not take a sentence that ends in a number for an equation", () => {
    const page = [...body, prose(172, "This follows from the bound that we derived in the section before (5)"), prose(184)];
    expect(findNumberedEquations([page], [612])).toEqual([]);
  });

  it("gives each of several equations on one row its own number", () => {
    const page = [
      ...body,
      line("y = Ch (1b)", 140, 230, 194),
      line("z = Dh (2b)", 280, 360, 194),
      line("(3b)", 488, 504, 194),
      line("w = x * K", 400, 450, 194),
      prose(230),
    ];
    expect(findNumberedEquations([page], [612]).map((each) => each.number)).toEqual(["1b", "2b", "3b"]);
  });
});
