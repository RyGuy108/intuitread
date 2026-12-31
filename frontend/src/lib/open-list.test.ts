import { describe, expect, it } from "vitest";

import type { Folder } from "./api";
import { byFolders, findEntries, type Entry } from "./open-list";

const folder = (id: string, parent_id: string | null = null) => ({ id, name: id, parent_id, topic: null, created_at: "" }) as Folder;
const FOLDERS = [folder("proteins"), folder("thesis"), folder("methods", "thesis"), folder("islam", "sources"), folder("sources", "thesis"), folder("chaperones", "proteins")];
const entry = (title: string, folderId: string | null, by = ""): Entry => ({ id: title, title, by, folderId });
const ENTRIES = [
  entry("Folding", "proteins"),
  entry("Raters", "methods", "Ann Smith, 2020"),
  entry("Outline", "thesis"),
  entry("Verses", "islam"),
  entry("Hadith", "islam"),
  entry("Loose", null),
  entry("Lost", "deleted"),
  entry("Heat shock", "chaperones"),
];
const shape = ({ groups, more }: ReturnType<typeof byFolders>) => ({ groups: groups.map(({ path, entries }) => [path.map(({ name }) => name).join("/"), entries.map(({ title }) => title).join()]), more });

describe("what can be opened from a folder", () => {
  it("starts with that folder, goes up to the outermost, and has the rest of its research and nothing else", () => {
    expect(shape(byFolders(ENTRIES, FOLDERS, "islam"))).toEqual({
      groups: [
        ["thesis/sources/islam", "Verses,Hadith"],
        ["thesis", "Outline"],
        ["thesis/methods", "Raters"],
      ],
      more: 0,
    });
    const between = entry("Notes on sources", "sources");
    expect(shape(byFolders([...ENTRIES, between], FOLDERS, "islam")).groups.map(([path]) => path)).toEqual(["thesis/sources/islam", "thesis/sources", "thesis", "thesis/methods"]);
  });

  it("never offers other research from a folder, and every folder from none", () => {
    expect(byFolders(ENTRIES, FOLDERS, "methods", true)).toEqual(byFolders(ENTRIES, FOLDERS, "methods"));
    const { groups, more } = shape(byFolders(ENTRIES, FOLDERS, null, true));
    expect(groups.map(([path]) => path)).toEqual(["", "proteins", "proteins/chaperones", "thesis", "thesis/methods", "thesis/sources/islam"]);
    expect(more).toBe(0);
  });

  it("has only what is in no folder, from there", () => {
    expect(shape(byFolders(ENTRIES, FOLDERS, null))).toEqual({ groups: [["", "Loose,Lost"]], more: 6 });
    expect(shape(byFolders(ENTRIES, FOLDERS, null, true)).groups[0][0]).toBe("");
  });
});

describe("typing a name", () => {
  const found = (query: string, from: string | null) => findEntries(ENTRIES, query, FOLDERS, from).map(({ title }) => title);
  it("finds in the whole research and in no other", () => {
    expect(found("h", "islam")).toEqual(["Hadith", "Raters", "Outline", "Verses"]);
    expect(found("folding", "islam")).toEqual([]);
  });
  it("finds in the whole library from no folder", () => {
    expect(found("folding", null)).toEqual(["Folding"]);
  });
  it("goes by authors and folders too", () => {
    expect(found("smith", "islam")).toEqual(["Raters"]);
    expect(found("proteins shock", "chaperones")).toEqual(["Heat shock"]);
  });
  it("puts the whole name first, then what starts with it", () => {
    const all = [entry("On notes", "thesis"), entry("Notes on notes", "thesis"), entry("Notes", "thesis")];
    expect(findEntries(all, "Notes ", FOLDERS, "thesis").map(({ title }) => title)).toEqual(["Notes", "Notes on notes", "On notes"]);
  });
});
