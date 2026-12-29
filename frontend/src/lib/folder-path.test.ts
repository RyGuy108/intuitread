import { expect, test } from "vitest";

import { folderPath } from "./folder-path";

const folder = (id: string, parent_id: string | null) => ({ id, name: id, parent_id, topic: null, created_at: "" });
const names = (path: Array<{ name: string }>) => path.map((f) => f.name);

test("a paper's folder is shown with the folders around it", () => {
  const folders = [folder("abstention", "llms"), folder("llms", null), folder("other", null)];
  expect(names(folderPath(folders, "abstention"))).toEqual(["llms", "abstention"]);
  expect(names(folderPath(folders, "other"))).toEqual(["other"]);
});

test("an unfiled paper, or a folder not loaded yet, has no path", () => {
  expect(folderPath([], null)).toEqual([]);
  expect(folderPath([], "gone")).toEqual([]);
});
