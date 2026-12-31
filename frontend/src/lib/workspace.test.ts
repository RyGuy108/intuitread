import { describe, expect, it } from "vitest";

import { canReturnTo, readSince, type Spot } from "./workspace";

describe("canReturnTo", () => {
  it("comes back to the library as it was, and to a paper", () => {
    for (const path of ["/", "/?folder=a1", "/papers/a1", "/papers/a1?back=q%3Dx", "/papers/a1?notebook=n1", "/notebooks/n1", "/notebooks/n1?beside=n2"]) expect(canReturnTo(path)).toBe(true);
  });

  it("does not take the main window to a page that is over, or that has its own window", () => {
    for (const path of ["/join?token=x", "/reset", "/papers/a1?window=1", "//evil.example/papers/a1", "https://evil.example/"]) expect(canReturnTo(path)).toBe(false);
  });
});

describe("readSince", () => {
  const spot = { page: 3, at: Date.parse("2026-12-30T10:00:00Z") } as Spot;

  it("follows the reader to where they read on another device", () => {
    expect(readSince(spot, { last_page: 9, last_opened_at: "2026-12-30T12:00:00Z" })).toBe(true);
  });

  it("keeps the exact place when nothing was read since, or on the same page", () => {
    expect(readSince(spot, { last_page: 2, last_opened_at: "2026-12-30T10:00:02Z" })).toBe(false);
    expect(readSince(spot, { last_page: 3, last_opened_at: "2026-12-30T12:00:00Z" })).toBe(false);
    expect(readSince(spot, { last_page: null, last_opened_at: null })).toBe(false);
  });
});
