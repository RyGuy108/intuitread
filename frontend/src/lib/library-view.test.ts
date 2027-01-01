import { expect, it } from "vitest";

import type { Folder } from "./api";
import { holds, leftLibraryAt, libraryAddress, viewFromParams, viewToQuery, workspaceOf, type View } from "./library-view";

const folder = (id: string, parent_id: string | null = null) => ({ id, name: id, parent_id }) as Folder;
const FOLDERS = [folder("llm"), folder("verify", "llm"), folder("quantum")];

it("finds the same page again from its address", () => {
  const views: View[] = [
    { kind: "all" },
    { kind: "all", tab: "notebooks" },
    { kind: "unfiled" },
    { kind: "folder", id: "llm" },
    { kind: "folder", id: "llm", tab: "recent" },
    { kind: "folder", id: "llm", tab: "reviews" },
    { kind: "review", id: "r1" },
    { kind: "review", id: "r1", folder: "llm" },
    { kind: "drafts" },
  ];
  for (const view of views) expect(viewFromParams(new URLSearchParams(viewToQuery(view)))).toEqual(view);
});

it("still opens the addresses from before there were workspaces", () => {
  expect(viewFromParams(new URLSearchParams("view=notebooks"))).toEqual({ kind: "all", tab: "notebooks" });
  expect(viewFromParams(new URLSearchParams("view=reviews"))).toEqual({ kind: "all", tab: "reviews" });
  expect(viewFromParams(new URLSearchParams("folder=llm"))).toEqual({ kind: "folder", id: "llm" });
});

it("knows the workspace of a folder, and what belongs to it", () => {
  expect(workspaceOf(FOLDERS, { kind: "folder", id: "verify" })).toBe("llm");
  expect(workspaceOf(FOLDERS, { kind: "unfiled" })).toBeNull();
  expect(workspaceOf(FOLDERS, { kind: "all" })).toBeUndefined();
  expect(workspaceOf(FOLDERS, { kind: "folder", id: "deleted" })).toBeUndefined();
  const places = ["llm", "verify", "quantum", null];
  expect(places.filter(holds(FOLDERS, { kind: "folder", id: "llm" }))).toEqual(["llm", "verify"]);
  expect(places.filter(holds(FOLDERS, { kind: "unfiled" }))).toEqual([null]);
  expect(places.filter(holds(FOLDERS, { kind: "all" }))).toEqual(places);
});

it("leads back to the library as it was left, but never into another workspace", () => {
  expect(libraryAddress("llm")).toBe("/?folder=llm&tab=recent");
  leftLibraryAt("folder=verify&q=beam", "llm");
  expect(libraryAddress("llm")).toBe("/?folder=verify&q=beam");
  expect(libraryAddress("quantum")).toBe("/?folder=quantum&tab=recent");
  expect(libraryAddress(null)).toBe("/?view=unfiled");
  leftLibraryAt("", undefined);
  expect(libraryAddress("quantum")).toBe("/");
});
