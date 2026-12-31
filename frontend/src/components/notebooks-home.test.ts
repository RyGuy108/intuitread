import { expect, it } from "vitest";

import type { Folder, NotebookSummary } from "@/lib/api";

import { byResearch } from "./notebooks-home";

const folder = (id: string, name: string, parent_id: string | null = null) => ({ id, name, parent_id }) as Folder;
const notebook = (id: string, folder_id: string | null) => ({ id, folder_id }) as NotebookSummary;

it("puts notebooks under the outermost folder around them, and those in none last", () => {
  const folders = [folder("thesis", "Thesis"), folder("inner", "Islam", "thesis"), folder("bio", "Biology")];
  const groups = byResearch([notebook("n1", "inner"), notebook("n2", null), notebook("n3", "bio"), notebook("n4", "thesis"), notebook("n5", "deleted")], folders);
  expect(groups.map((group) => [group.folder?.name ?? null, group.list.map(({ id }) => id)])).toEqual([
    ["Biology", ["n3"]],
    ["Thesis", ["n1", "n4"]],
    [null, ["n2", "n5"]],
  ]);
});
