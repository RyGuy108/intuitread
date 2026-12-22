import { beforeEach, describe, expect, it, vi } from "vitest";

import { dropDraft, keepDraft, keepNewNote, readDraft, readNewNote } from "./drafts";

describe("drafts", () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
    });
  });

  it("keeps what was typed until it is saved", () => {
    keepDraft("a", "half a thou");
    expect(readDraft("a")).toBe("half a thou");
    keepDraft("a", "saved text ", "saved text"); // nothing new to lose
    expect(readDraft("a")).toBeNull();
    keepDraft("a", "x");
    dropDraft("a");
    expect(readDraft("a")).toBeNull();
  });

  it("keeps a new margin note with its place on the page", () => {
    keepNewNote("n", { y: 0.4, text: "Why?" });
    expect(readNewNote("n")).toEqual({ y: 0.4, text: "Why?" });
    keepNewNote("n", { y: 0.4, text: "  " });
    expect(readNewNote("n")).toBeNull();
    keepDraft("n", "{broken");
    expect(readNewNote("n")).toBeNull();
  });

  it("does nothing when the browser blocks storage", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("blocked");
      },
    });
    keepDraft("a", "text");
    expect(readDraft("a")).toBeNull();
  });
});
