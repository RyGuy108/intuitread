// What the library shows, and its address. A workspace is an outermost folder and everything in it: its
// folders, papers, websites, notebooks, literature reviews and open tabs.

import type { Folder } from "./api";
import { folderPath, researchOf } from "./folder-path";

/** The tabs over a workspace or folder. */
export const LIBRARY_TABS = { recent: "Recent", papers: "All papers", notebooks: "Notebooks", reviews: "Literature review" } as const;
export type LibraryTab = keyof typeof LIBRARY_TABS;

/** A folder, what is in no folder, or everything. Without a tab it shows the papers. */
export type Place = { kind: "all"; tab?: LibraryTab } | { kind: "unfiled"; tab?: LibraryTab } | { kind: "folder"; id: string; tab?: LibraryTab };

export type View =
  | Place
  | { kind: "teamFolder"; id: string; lists?: boolean; notes?: string }
  | { kind: "teamReview"; id: string }
  /** With the folder it is for, when it was opened from there. */
  | { kind: "review"; id: string; folder?: string }
  | { kind: "drafts" }
  | { kind: "draft"; id: string; claim?: number };

export const isPlace = (view: View): view is Place => view.kind === "all" || view.kind === "unfiled" || view.kind === "folder";

/** An outermost folder, null for what is in no folder, or undefined where there is neither. */
export type Workspace = string | null | undefined;

export const workspaceOf = (folders: Folder[], view: View): Workspace =>
  view.kind === "unfiled" ? null : view.kind === "folder" ? (researchOf(folders, view.id) ?? undefined) : view.kind === "review" ? (researchOf(folders, view.folder ?? null) ?? undefined) : undefined;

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
  return { kind: view === "unfiled" ? "unfiled" : "all", ...tab };
}

/** Its address without the "?", or "" for all papers. */
export function viewToQuery(view: View): string {
  if (view.kind === "teamFolder") return `team-folder=${view.id}${view.lists ? "&show=lists" : ""}`;
  if (view.kind === "teamReview") return `team-review=${view.id}`;
  if (view.kind === "review") return `review=${view.id}${view.folder ? `&folder=${view.folder}` : ""}`;
  if (view.kind === "drafts") return "view=drafts";
  if (view.kind === "draft") return `draft=${view.id}`;
  const params = new URLSearchParams();
  if (view.kind === "folder") params.set("folder", view.id);
  if (view.kind === "unfiled") params.set("view", "unfiled");
  if (view.tab && view.tab !== "papers") params.set("tab", view.tab);
  return params.toString();
}

/** Whether something in this folder, or in none, belongs to what is open. */
export function holds(folders: Folder[], place: Place): (folderId: string | null) => boolean {
  if (place.kind === "all") return () => true;
  if (place.kind === "unfiled") return (id) => !id;
  return (id) => folderPath(folders, id).some((folder) => folder.id === place.id);
}

let left: { address: string; workspace: Workspace } | null = null;
/** Remembers what the library showed, for the Library tab over papers and notebooks. */
export const leftLibraryAt = (query: string, workspace: Workspace) => void (left = { address: query ? `/?${query}` : "/", workspace });
/** Where the Library tab leads from something in this workspace: to what was shown there last, or else to what is recent in it. */
export function libraryAddress(workspace: string | null): string {
  if (left && (left.workspace === undefined || left.workspace === workspace)) return left.address;
  return `/?${viewToQuery(workspace ? { kind: "folder", id: workspace, tab: "recent" } : { kind: "unfiled" })}`;
}
