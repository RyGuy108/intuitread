import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refusal } from "./api";
import { forgetTyped, keepTyped, readTyped } from "./typed";

describe("typed text", () => {
  beforeEach(() => {
    const store: Record<string, string> = {};
    Object.defineProperties(store, {
      getItem: { value: (key: string) => store[key] ?? null },
      setItem: { value: (key: string, value: string) => void (store[key] = value) },
      removeItem: { value: (key: string) => void delete store[key] },
    });
    vi.stubGlobal("window", { sessionStorage: store });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is kept until it is sent", () => {
    keepTyped("ask.1", "half a question");
    expect(readTyped("ask.1")).toBe("half a question");
    expect(readTyped("ask.2")).toBe("");
    keepTyped("ask.1", "");
    expect(readTyped("ask.1")).toBe("");
  });

  it("is forgotten on signing out, and nothing else is", () => {
    keepTyped("ask.1", "mine");
    window.sessionStorage.setItem("other", "kept");
    forgetTyped();
    expect(readTyped("ask.1")).toBe("");
    expect(window.sessionStorage.getItem("other")).toBe("kept");
  });

  it("does nothing when the browser blocks storage", () => {
    vi.stubGlobal("window", undefined);
    keepTyped("a", "text");
    forgetTyped();
    expect(readTyped("a")).toBe("");
  });
});

describe("refusal", () => {
  it("says how long a text may be in plain words", () => {
    expect(refusal({ type: "string_too_long", msg: "String should have at most 4000 characters", ctx: { max_length: 4000 } })).toBe(
      "This text is too long. Shorten it to 4,000 characters or fewer.",
    );
    expect(refusal({ type: "string_too_short", msg: "String should have at least 1 character", ctx: { min_length: 1 } })).toBe(
      "Fill in every field. One is empty or only has spaces.",
    );
    expect(refusal({ type: "other", msg: "Something else" })).toBe("Something else");
  });
});
