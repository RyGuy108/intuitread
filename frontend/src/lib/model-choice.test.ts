import { expect, test } from "vitest";

import { ownModelNotice, parseContext, whereTextGoes } from "./model-choice";

test("no notice unless the reader's own model answers", () => {
  expect(ownModelNotice({ provider: "anthropic", model: "claude-opus-5-5", pages_read: null, pages_total: null })).toBeNull();
});

test("the notice says when a paper is too long to read at once", () => {
  const own = { provider: "custom", model: "qwen3:4b" };
  expect(ownModelNotice({ ...own, pages_read: null, pages_total: null })).toContain("qwen3:4b. Check them");
  expect(ownModelNotice({ ...own, pages_read: 6, pages_total: 15 })).toContain("about 6 pages of this paper’s 15");
});

test("only a model on this computer is said to keep papers on it", () => {
  expect(whereTextGoes("computer")).toContain("the AI sends no paper text");
  expect(whereTextGoes("network")).toContain("are sent to that computer");
  expect(whereTextGoes("internet")).toContain("sent to that service");
});

test("an empty context size means automatic", () => {
  expect(parseContext("")).toBeNull();
  expect(parseContext("16384")).toBe(16384);
});
