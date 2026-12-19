import { describe, expect, it } from "vitest";

import { cleanText } from "./page-selection";

describe("cleanText", () => {
  it("rejoins words hyphenated across lines and collapses whitespace", () => {
    expect(cleanText("the sec-\nond line\n  and  more ")).toBe("the second line and more");
  });
});
