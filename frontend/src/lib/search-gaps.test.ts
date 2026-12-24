import { expect, test } from "vitest";

import { searchGap } from "./search-gaps";

test("says nothing when every service answered", () => {
  expect(searchGap(["openalex", "arxiv"], [], {}, "map")).toBeNull();
});

test("warns most when OpenAlex is the one missing, with the fix", () => {
  const gap = searchGap(["arxiv"], ["openalex"], { openalex: "Set a key." }, "map");
  expect(gap?.what).toBe("OpenAlex did not answer any of the searches.");
  expect(gap?.effect).toContain("probably missing important ones");
  expect(gap?.fixes).toEqual(["Set a key."]);
});

test("tells a silent service from one that missed some", () => {
  const gap = searchGap(["openalex"], ["semantic_scholar", "arxiv", "openalex"], {}, "review");
  expect(gap?.what).toBe(
    "Semantic Scholar and arXiv did not answer any of the searches. OpenAlex answered only some of the searches.",
  );
  expect(gap?.effect).toBe("This review may be missing papers.");
  expect(gap?.fixes).toEqual(["Searching again later may find more."]);
});
