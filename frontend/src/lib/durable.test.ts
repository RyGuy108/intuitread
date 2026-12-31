import { describe, expect, it } from "vitest";

import { isNewer } from "./durable";

describe("isNewer", () => {
  it("takes what the browser lost in a crash", () => {
    expect(isNewer({ at: 5 }, null)).toBe(true);
    expect(isNewer({ at: 5 }, '{"at":4}')).toBe(true);
    expect(isNewer({ at: 5 }, "{broken")).toBe(true);
  });

  it("leaves what is as new, and ignores what it can't read", () => {
    expect(isNewer({ at: 5 }, '{"at":5}')).toBe(false);
    expect(isNewer({ at: 5 }, '{"at":6}')).toBe(false);
    expect(isNewer({}, null)).toBe(false);
    expect(isNewer(undefined, null)).toBe(false);
  });
});
