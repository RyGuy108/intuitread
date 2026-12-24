import { expect, test } from "vitest";

import type { DuplicateCopy } from "./api";
import { groupKey, workIn } from "./duplicates";

const copy = (id: string, fields: Partial<DuplicateCopy> = {}) =>
  ({ paper: { id }, highlights: 0, margin_notes: 0, messages: 0, has_summary: false, ...fields }) as DuplicateCopy;

test("a group is the same group in any order", () => {
  expect(groupKey({ copies: [copy("b"), copy("a")] })).toBe(groupKey({ copies: [copy("a"), copy("b")] }));
});

test("says what each copy holds", () => {
  expect(workIn(copy("a"))).toBe("no notes or chat");
  expect(workIn(copy("a", { highlights: 1, messages: 4, has_summary: true }))).toBe("1 highlight, 4 chat messages, your summary");
});
