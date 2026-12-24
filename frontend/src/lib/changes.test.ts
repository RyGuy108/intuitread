import { expect, test } from "vitest";

import { changeLinks } from "./changes";

const line = (folder_id: string | null, map_id: string | null = null) => ({ text: "", titles: [], folder_id, map_id });

test("each folder and map is linked once, on its last line", () => {
  expect(changeLinks([line("a"), line("a"), line(null), line(null, "m")], "assistant")).toEqual([
    null,
    "/?folder=a",
    null,
    "/?map=m",
  ]);
});

test("the page the reader is on is not linked", () => {
  expect(changeLinks([line("a"), line(null, "m")], "reading-maps/m")).toEqual(["/?folder=a", null]);
});
