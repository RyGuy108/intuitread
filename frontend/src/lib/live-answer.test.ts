import { describe, expect, it, vi } from "vitest";

import { LiveAnswerStore, showable } from "./live-answer";

describe("showable", () => {
  it("leaves complete Markdown alone", () => {
    const text = "**Bold** and $x^2$, then\n\n$$\ny = 1\n$$\n\nand [[A paper]].";
    expect(showable(text)).toBe(text);
  });

  it("holds back a formula until it is complete", () => {
    expect(showable("The cost is $O(n")).toBe("The cost is ");
    expect(showable("So:\n\n$$\n\\frac{a}{")).toBe("So:");
    expect(showable("Both $a$ and $\\sqrt")).toBe("Both $a$ and ");
  });

  it("does not take a price for a formula", () => {
    expect(showable("It costs $5 a month")).toBe("It costs $5 a month");
  });

  it("closes bold text and holds back half a link", () => {
    expect(showable("This is **very imp")).toBe("This is **very imp**");
    expect(showable("This is **")).toBe("This is ");
    expect(showable("See [[Attention is")).toBe("See ");
  });

  it("leaves code as it is", () => {
    expect(showable("```\ncost = $x ** 2")).toBe("```\ncost = $x ** 2");
  });
});

describe("LiveAnswerStore", () => {
  it("tells its listeners about each new text until they leave", () => {
    const store = new LiveAnswerStore();
    const listener = vi.fn();
    const leave = store.subscribe(listener);
    store.set({ id: "q1", text: "One" });
    leave();
    store.set({ id: "q1", text: "One two" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).toEqual({ id: "q1", text: "One two" });
  });
});
