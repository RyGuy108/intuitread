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

/** The folders of the same research: the outermost one around a folder, then all within it, as the
 * tree has them. Empty when there is no such folder. */
export function folderFamily(folders: Folder[], id: string | null): Folder[] {
  const family: Folder[] = [];
  const add = (folder: Folder) => {
    if (family.includes(folder)) return;
    family.push(folder);
    folders
      .filter((each) => each.parent_id === folder.id)
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach(add);
  };
  const [outermost] = folderPath(folders, id);
  if (outermost) add(outermost);
  return family;
}
