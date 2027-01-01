import { expect, it } from "vitest";

import type { Folder } from "@/lib/api";

import { choicesFrom } from "./folder-choices";

const folder = (id: string, parent_id: string | null = null) => ({ id, name: id, parent_id }) as Folder;
const OPTIONS = [
  { folder: folder("llm"), depth: 0 },
  { folder: folder("verify", "llm"), depth: 1 },
  { folder: folder("quantum"), depth: 0 },
  { folder: folder("spin", "quantum"), depth: 1 },
];

it("lists the folders of one workspace, and the others only by name", () => {
  const names = (from: string | null) => {
    const { own, others } = choicesFrom(OPTIONS, from);
    return [own.map((each) => each.folder.id), others.map(({ id }) => id)];
  };
  expect(names("verify")).toEqual([["llm", "verify"], ["quantum"]]);
  expect(names(null)).toEqual([[], ["llm", "quantum"]]);
});
