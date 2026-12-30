import { beforeEach, describe, expect, it, vi } from "vitest";

import { keepSummary, unsavedSummary } from "./drafts";

describe("an unsaved summary", () => {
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

  it("comes back until the server has it", () => {
    keepSummary("p", "old and new", "old");
    expect(unsavedSummary("p", "old")).toBe("old and new");
    expect(unsavedSummary("other", "old")).toBe("old");
    keepSummary("p", "old and new", "old and new");
    expect(unsavedSummary("p", "old")).toBe("old");
  });

  it("may be emptied", () => {
    keepSummary("p", "", "old");
    expect(unsavedSummary("p", "old")).toBe("");
  });

  it("never replaces what was written elsewhere since", () => {
    keepSummary("p", "typed here", "old");
    expect(unsavedSummary("p", "typed there")).toBe("typed there\n\n---\n\ntyped here");
    expect(unsavedSummary("p", "typed here")).toBe("typed here");
  });
});
