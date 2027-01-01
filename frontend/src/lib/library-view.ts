// What the library shows, and its address. A workspace is an outermost folder and everything in it: its
// folders, papers, websites, notebooks, literature reviews and open tabs.

import type { Folder, PaperSummary, Team } from "./api";
import { remember } from "./drafts";
import { folderPath, researchOf } from "./folder-path";

/** The tabs over a workspace or folder. */
export const LIBRARY_TABS = { recent: "Recent", papers: "All papers", notebooks: "Notebooks", reviews: "Literature review" } as const;
export type LibraryTab = keyof typeof LIBRARY_TABS;

/** A folder, or "unfiled" while the folders are not read yet. Without a tab it shows the papers. */
export type Place = { kind: "unfiled"; tab?: LibraryTab } | { kind: "folder"; id: string; tab?: LibraryTab };

/** Where a search looks: a place, or every workspace. */
export type Reach = Place | { kind: "all" };

export type View =
  /** The workspace that was open last. */
  | { kind: "home"; tab?: LibraryTab }
  | Place
  | { kind: "teamFolder"; id: string; lists?: boolean; notes?: string }
  | { kind: "teamReview"; id: string }
  /** With the folder it is for, when it was opened from there. */
  | { kind: "review"; id: string; folder?: string }
  | { kind: "drafts" }
  | { kind: "draft"; id: string; claim?: number };

export const isPlace = (view: View): view is Place => view.kind === "unfiled" || view.kind === "folder";

/** An outermost folder, null while none is known, or undefined for what is no part of one. */
export type Workspace = string | null | undefined;

/** The folder that something is in, for a place that says "Folder". A workspace is not one. */
export function folderNamed(folders: Folder[], id: string | null): string {
  const folder = folders.find((each) => each.id === id);
  return folder?.parent_id ? folder.name : "—";
}

export function workspaceOf(folders: Folder[], view: View, teams: Team[] = []): Workspace {
  if (view.kind === "unfiled") return null;
  if (view.kind === "folder") return researchOf(folders, view.id) ?? undefined;
  if (view.kind === "review") return researchOf(folders, view.folder ?? null) ?? undefined;
  // What a team shares is shown in one's workspace for that team.
  if (view.kind !== "teamFolder") return undefined;
  const team = teams.find((each) => each.folders.some(({ id }) => id === view.id));
  return team && folders.find((folder) => folder.team_id === team.id)?.id;
}

export function viewFromParams(params: URLSearchParams): View {
  const teamFolder = params.get("team-folder");
  if (teamFolder) return { kind: "teamFolder", id: teamFolder, lists: params.get("show") === "lists", notes: params.get("notes") ?? undefined };
  const teamReview = params.get("team-review");
  if (teamReview) return { kind: "teamReview", id: teamReview };
  const review = params.get("review");
  const folder = params.get("folder");
  if (review) return { kind: "review", id: review, ...(folder && { folder }) };
  const draft = params.get("draft");
  if (draft) return { kind: "draft", id: draft, claim: Number(params.get("claim")) || undefined };
  const view = params.get("view");
  if (view === "drafts") return { kind: "drafts" };
  // Before there were workspaces, the notebooks and reviews of all folders were views of their own.
  const named = params.get("tab") ?? view;
  const tab = named === "notebooks" || named === "reviews" ? { tab: named as LibraryTab } : {};
  if (folder) return { kind: "folder", id: folder, ...(named === "recent" ? { tab: named } : tab) };
  return { kind: "home", ...(named === "recent" ? { tab: named } : tab) };
}

/** Its address without the "?". */
export function viewToQuery(view: View): string {
  if (view.kind === "teamFolder") return `team-folder=${view.id}${view.lists ? "&show=lists" : ""}`;
  if (view.kind === "teamReview") return `team-review=${view.id}`;
  if (view.kind === "review") return `review=${view.id}${view.folder ? `&folder=${view.folder}` : ""}`;
  if (view.kind === "drafts") return "view=drafts";
  if (view.kind === "draft") return `draft=${view.id}`;
  const params = new URLSearchParams();
  if (view.kind === "folder") params.set("folder", view.id);
  if (view.tab && view.tab !== "papers") params.set("tab", view.tab);
  return params.toString();
}

/** Whether something in this folder, or in none, belongs to what is open. */
export function holds(folders: Folder[], place: Reach): (folderId: string | null) => boolean {
  if (place.kind === "all") return () => true;
  if (place.kind === "unfiled") return (id) => !id;
  return (id) => folderPath(folders, id).some((folder) => folder.id === place.id);
}

const LAST_KEY = "intuitread.workspace";
/** The workspace that was open last in this browser. */
export function lastWorkspace(): string | undefined {
  try {
    return window.localStorage.getItem(LAST_KEY) || undefined;
  } catch {
    return undefined; // storage is blocked, or there is no browser yet
  }
}

/**
 * What the library opens with: the workspace that was open last, or else the one with the paper that was
 * read last. Everyone has one (app/services/folders.py), so there is none only when they couldn't be read.
 */
export function homeOf(folders: Folder[], papers: Array<Pick<PaperSummary, "folder_id" | "last_opened_at">>, last: string | undefined): { kind: "folder"; id: string } | { kind: "unfiled" } {
  const workspaces = folders.filter((folder) => !folder.parent_id);
  const read = papers.filter((paper) => paper.last_opened_at && paper.folder_id).sort((a, b) => b.last_opened_at!.localeCompare(a.last_opened_at!));
  const ids = [last, ...read.map((paper) => researchOf(folders, paper.folder_id)), [...workspaces].sort((a, b) => a.name.localeCompare(b.name))[0]?.id];
  const id = ids.find((each) => workspaces.some((folder) => folder.id === each));
  return id ? { kind: "folder", id } : { kind: "unfiled" };
}

let left: { address: string; workspace: Workspace } | null = null;
/** Remembers what the library showed, for the Library tab over papers and notebooks. */
export function leftLibraryAt(query: string, workspace: Workspace): void {
  left = { address: query ? `/?${query}` : "/", workspace };
  if (workspace) remember(LAST_KEY, workspace);
}
/** Where the Library tab leads from something in this workspace: to what was shown there last, or else to what is recent in it. */
export function libraryAddress(workspace: string | null): string {
  if (left && (left.workspace === undefined || left.workspace === workspace)) return left.address;
  return workspace ? `/?${viewToQuery({ kind: "folder", id: workspace, tab: "recent" })}` : "/";
}
