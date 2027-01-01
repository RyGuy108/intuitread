import { expect, test } from "vitest";

import { folderFamily, folderPath } from "./folder-path";

const folder = (id: string, parent_id: string | null) => ({ id, name: id, parent_id, topic: null, team_id: null, created_at: "" });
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

test("the family of a folder is the outermost one around it and all within that, as the tree has them", () => {
  const folders = [folder("methods", "thesis"), folder("islam", "sources"), folder("other", null), folder("sources", "thesis"), folder("thesis", null), folder("deep", "other")];
  const family = ["thesis", "methods", "sources", "islam"];
  for (const id of family) expect(names(folderFamily(folders, id))).toEqual(family);
  expect(names(folderFamily(folders, "deep"))).toEqual(["other", "deep"]);
  expect(folderFamily(folders, null)).toEqual([]);
  expect(folderFamily(folders, "gone")).toEqual([]);
});
