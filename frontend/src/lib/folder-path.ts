import type { Folder } from "./api";

/** The folder and those around it, outermost first. Empty when it is not in the list. */
export function folderPath(folders: Folder[], id: string | null): Folder[] {
  const path: Folder[] = [];
  for (let at = id; at; ) {
    const folder = folders.find((f) => f.id === at);
    if (!folder || path.includes(folder)) break;
    path.unshift(folder);
    at = folder.parent_id;
  }
  return path;
}
