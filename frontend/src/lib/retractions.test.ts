import { expect, test } from "vitest";

import type { Retraction } from "./api";
import { retractedIn, retractionText } from "./retractions";

const check = (retracted: boolean | null, can_check = true): Retraction => ({
  paper_id: "a",
  source_id: null,
  retracted,
  checked_at: retracted === null ? null : "2027-01-01T12:00:00Z",
  can_check,
});

test("what is said of a retracted work, one that isn't, and one that could not be checked", () => {
  expect(retractionText(check(true))).toMatch(/^Retracted, according to OpenAlex on .*2027\. It doesn’t give the reason\.$/);
  expect(retractionText(check(false))).toMatch(/^No retraction on record in OpenAlex on .*2027\.$/);
  expect(retractionText(check(null))).toBe("Not checked for retraction.");
  expect(retractionText(check(null, false))).toBe("Not checked for retraction: it has no DOI to look it up by.");
});

test("each retracted work is counted once, and one that could not be checked is not", () => {
  const cite = (paperId: string, type = "citation") => ({ type, attrs: { paperId, sourceId: null, page: 1 } });
  const doc = { type: "doc", content: [cite("b", "passage"), { type: "paragraph", content: [cite("a"), cite("c"), cite("a")] }, cite("a", "figure")] };
  const known = new Map([
    ["paper:a", check(true)],
    ["paper:b", check(false)],
    ["paper:c", check(null)],
  ]);
  expect(retractedIn(doc, known)).toEqual(["paper:a"]);
});
