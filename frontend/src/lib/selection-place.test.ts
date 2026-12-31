import { describe, expect, it } from "vitest";

import { barTop, scrolled, type SelectedPlace } from "./selection-place";

const view = { top: 100, bottom: 700 };
const lines = (top: number, bottom: number): SelectedPlace => ({ x: 300, top, bottom, end: { top: bottom - 16, bottom }, view });

describe("barTop", () => {
  it("is under a word, and above it at the bottom of the window", () => {
    expect(barTop(lines(300, 316))).toBe(324);
    expect(barTop(lines(674, 690))).toBe(626);
  });

  it("is under a word at the very top, never over the reader's bar", () => {
    expect(barTop(lines(96, 112))).toBe(120);
  });

  it("stays in view for text that goes on past the bottom, as a whole page does", () => {
    expect(barTop(lines(150, 1400))).toBe(652);
    expect(barTop(lines(-900, 1400))).toBe(652);
  });

  it("goes away only when none of the text is in view", () => {
    expect(barTop(scrolled(lines(300, 316), 250))).toBeNull();
    expect(barTop(scrolled(lines(300, 316), -420))).toBeNull();
    expect(barTop(scrolled(lines(300, 316), 100))).toBe(224);
  });
});
