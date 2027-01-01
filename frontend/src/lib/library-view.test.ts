import { expect, it } from "vitest";

import type { Folder, Team } from "./api";
import { folderNamed, holds, homeOf, lastWorkspace, leftLibraryAt, libraryAddress, viewFromParams, viewToQuery, workspaceOf, type View } from "./library-view";

const folder = (id: string, parent_id: string | null = null) => ({ id, name: id, parent_id }) as Folder;
const FOLDERS = [folder("llm"), folder("verify", "llm"), folder("quantum")];

it("finds the same page again from its address", () => {
  const views: View[] = [
    { kind: "home" },
    { kind: "home", tab: "recent" },
    { kind: "home", tab: "notebooks" },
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
  expect(viewFromParams(new URLSearchParams("view=notebooks"))).toEqual({ kind: "home", tab: "notebooks" });
  expect(viewFromParams(new URLSearchParams("view=reviews"))).toEqual({ kind: "home", tab: "reviews" });
  // What was in no workspace has been put in one.
  expect(viewFromParams(new URLSearchParams("view=unfiled&tab=recent"))).toEqual({ kind: "home", tab: "recent" });
  expect(viewFromParams(new URLSearchParams("folder=llm"))).toEqual({ kind: "folder", id: "llm" });
});

it("shows what a team shares in one's own workspace for that team", () => {
  const folders = [...FOLDERS, { ...folder("lab"), team_id: "t" }];
  const teams = [{ id: "t", folders: [{ id: "attention" }] }] as Team[];
  expect(workspaceOf(folders, { kind: "teamFolder", id: "attention" }, teams)).toBe("lab");
  expect(workspaceOf(folders, { kind: "teamFolder", id: "attention" })).toBeUndefined();
  expect(workspaceOf(folders, { kind: "teamFolder", id: "deleted" }, teams)).toBeUndefined();
});

it("knows the workspace of a folder, and what belongs to it", () => {
  expect(workspaceOf(FOLDERS, { kind: "folder", id: "verify" })).toBe("llm");
  expect(workspaceOf(FOLDERS, { kind: "unfiled" })).toBeNull();
  expect(workspaceOf(FOLDERS, { kind: "drafts" })).toBeUndefined();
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
  expect(libraryAddress(null)).toBe("/");
  leftLibraryAt("", undefined);
  expect(libraryAddress("quantum")).toBe("/");
});

it("opens with the workspace that was open last, or the one that was read in last", () => {
  const papers = [
    { folder_id: "verify", last_opened_at: "2026-12-01T00:00:00Z" },
    { folder_id: "quantum", last_opened_at: "2026-12-02T00:00:00Z" },
    { folder_id: null, last_opened_at: "2026-12-03T00:00:00Z" },
  ];
  expect(homeOf(FOLDERS, papers, "llm")).toEqual({ kind: "folder", id: "llm" });
  expect(homeOf(FOLDERS, papers, undefined)).toEqual({ kind: "folder", id: "quantum" });
  // Deleted since, or never opened: it opens with one that is there.
  expect(homeOf(FOLDERS, [], "deleted")).toEqual({ kind: "folder", id: "llm" });
  expect(homeOf([], papers, undefined)).toEqual({ kind: "unfiled" });
  expect(lastWorkspace()).toBeUndefined();
});

it("names the folder something is in, and never the workspace", () => {
  expect(folderNamed(FOLDERS, "verify")).toBe("verify");
  for (const id of ["llm", "deleted", null]) expect(folderNamed(FOLDERS, id)).toBe("—");
});
