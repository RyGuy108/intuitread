import { expect, test } from "vitest";

import { summaryLine } from "./summary-line";

test("a summary's Markdown is left out of its line", () => {
  expect(summaryLine("## Main idea\n\n- **Local** windows, *not* full attention\n- [x] see [[Longformer|the first one]]")).toBe(
    "Main idea Local windows, not full attention see the first one",
  );
  expect(summaryLine("> 1. From [the site](https://a.b/c)\n---\nand [[Attention Is All You Need]]")).toBe(
    "From the site and Attention Is All You Need",
  );
});

test("math and plain text stay as they are", () => {
  expect(summaryLine("Cost is $O(n^2)$, or 2 * 3 * n with d_model")).toBe("Cost is $O(n^2)$, or 2 * 3 * n with d_model");
  expect(summaryLine("---")).toBe("");
});
