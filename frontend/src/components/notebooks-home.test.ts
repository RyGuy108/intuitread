import { expect, it } from "vitest";

import type { Folder, NotebookSummary } from "@/lib/api";

import { byFolder } from "./notebooks-home";

const folder = (id: string, name: string, parent_id: string | null = null) => ({ id, name, parent_id }) as Folder;
const notebook = (id: string, folder_id: string | null) => ({ id, folder_id }) as NotebookSummary;
const FOLDERS = [folder("thesis", "Thesis"), folder("inner", "Islam", "thesis"), folder("deep", "Kalam", "inner"), folder("bio", "Biology")];
const shown = (groups: ReturnType<typeof byFolder>) => groups.map((group) => [group.folder?.name ?? null, group.list.map(({ id }) => id)]);

it("puts all notebooks under their workspace, and those in no folder last", () => {
  const all = [notebook("n1", "inner"), notebook("n2", null), notebook("n3", "bio"), notebook("n4", "thesis"), notebook("n5", "deleted")];
  expect(shown(byFolder(all, FOLDERS, null))).toEqual([
    ["Biology", ["n3"]],
    ["Thesis", ["n1", "n4"]],
    [null, ["n2", "n5"]],
  ]);
});

it("puts those of a workspace under the folders in it, its own first", () => {
  expect(shown(byFolder([notebook("n1", "deep"), notebook("n4", "thesis"), notebook("n6", "inner")], FOLDERS, "thesis"))).toEqual([
    ["Thesis", ["n4"]],
    ["Islam", ["n1", "n6"]],
  ]);
});
