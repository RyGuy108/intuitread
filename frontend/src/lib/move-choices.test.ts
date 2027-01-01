import { expect, it } from "vitest";

import type { Folder } from "./api";
import { moveChoices } from "./move-choices";

const folder = (id: string, parent_id: string | null = null, team_id: string | null = null) => ({ id, name: id, parent_id, team_id }) as Folder;
const FOLDERS = [folder("lab", null, "t"), folder("quantum"), folder("spin", "quantum"), folder("llm"), folder("verify", "llm"), folder("beam", "verify")];
const ids = (from: string | null, query?: string, without?: string) => {
  const { here, elsewhere } = moveChoices(FOLDERS, from, query, without);
  return [here.map(({ folder }) => folder.id), elsewhere.map((spots) => spots.map(({ folder }) => folder.id))];
};

it("keeps the folders of this workspace apart from other workspaces, those of teams last", () => {
  expect(ids("beam")).toEqual([["llm", "verify", "beam"], [["quantum", "spin"], ["lab"]]]);
  expect(ids(null)).toEqual([[], [["llm", "verify", "beam"], ["quantum", "spin"], ["lab"]]]);
});

it("finds a folder by name in every workspace, and says where it is", () => {
  expect(ids("llm", "sp")).toEqual([[], [["spin"]]]);
  const [found] = moveChoices(FOLDERS, "quantum", "bea").elsewhere[0];
  expect([found.path, found.depth]).toEqual(["llm / verify", 2]);
});

it("does not offer a folder itself or what is inside it", () => {
  expect(ids("llm", "", "verify")[0]).toEqual(["llm"]);
});
