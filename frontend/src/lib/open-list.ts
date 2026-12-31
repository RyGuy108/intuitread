import type { Folder } from "./api";
import { folderFamily, folderPath } from "./folder-path";

/** A notebook or a paper that can be opened. */
export interface Entry {
  /** The name of its tab. */
  id: string;
  title: string;
  /** Who wrote the paper. Empty for a notebook. */
  by: string;
  folderId: string | null;
}

/** What is in one folder. */
export interface EntryGroup {
  /** The folder with those around it, outermost first. Empty for what is in no folder. */
  path: Folder[];
  entries: Entry[];
}

/**
 * What can be opened from a folder, folder by folder: its own first, then those around it on the way
 * up to the outermost one, then the rest of its research. Other research is no part of it. What is in
 * no folder belongs with nothing, so from there `all` lists every folder; `more` is how many are left.
 */
export function byFolders(entries: Entry[], folders: Folder[], folderId: string | null, all = false): { groups: EntryGroup[]; more: number } {
  const known = new Set(folders.map(({ id }) => id));
  const inFolder = new Map<string | null, Entry[]>();
  for (const entry of entries) {
    const at = entry.folderId && known.has(entry.folderId) ? entry.folderId : null;
    if (!inFolder.has(at)) inFolder.set(at, []);
    inFolder.get(at)!.push(entry);
  }
  const own = folderId && known.has(folderId) ? folderId : null;
  const up = folderPath(folders, own).reverse();
  const order = new Set<string | null>([own, ...[...up, ...folderFamily(folders, own)].map(({ id }) => id)]);
  if (all && !own) {
    const outermost = folders.filter(({ parent_id }) => !parent_id || !known.has(parent_id)).sort((a, b) => a.name.localeCompare(b.name));
    for (const each of outermost) for (const { id } of folderFamily(folders, each.id)) order.add(id);
  }
  const groups = [...order].flatMap((id) => (inFolder.has(id) ? [{ path: folderPath(folders, id), entries: inFolder.get(id)! }] : []));
  return { groups, more: own ? 0 : entries.length - groups.reduce((sum, group) => sum + group.entries.length, 0) };
}

/** What is in the same research as a folder. From no folder, everything is. */
export function related<T>(all: T[], folderOf: (each: T) => string | null, folders: Folder[], folderId: string | null): T[] {
  const family = new Set(folderFamily(folders, folderId).map(({ id }) => id));
  return family.size ? all.filter((each) => family.has(folderOf(each) ?? "")) : all;
}

/**
 * Those of the same research with every word in their name, authors or folders. The whole name comes
 * first, then a name with what was typed in it.
 */
export function findEntries(entries: Entry[], query: string, folders: Folder[], folderId: string | null): Entry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const typed = words.join(" ");
  const rank = (title: string) => (title.trim() === typed ? 0 : title.startsWith(typed) ? 1 : title.includes(typed) ? 2 : 3);
  const places = new Map<string | null, string>();
  const placeOf = (id: string | null) => {
    if (!places.has(id)) places.set(id, folderPath(folders, id).map(({ name }) => name).join(" ").toLowerCase());
    return places.get(id)!;
  };
  return related(entries, (entry) => entry.folderId, folders, folderId)
    .map((entry) => ({ entry, title: entry.title.toLowerCase() }))
    .filter(({ entry, title }) => words.every((word) => title.includes(word) || entry.by.toLowerCase().includes(word) || placeOf(entry.folderId).includes(word)))
    .sort((a, b) => rank(a.title) - rank(b.title))
    .map(({ entry }) => entry);
}
