// Where something can be moved to. Another folder of the same workspace and another workspace are two
// different things: with the second, it also leaves the tabs, notebooks and searches it was with.

import type { Folder } from "./api";
import { folderFamily, folderPath } from "./folder-path";

export interface Spot {
  folder: Folder;
  /** How many folders it is inside of. A workspace is in none. */
  depth: number;
  /** The folders around it, for one that a search found. */
  path: string;
}

export interface MoveChoices {
  /** The workspace that it is in now, with its folders. */
  here: Spot[];
  /** The others, each with its folders. */
  elsewhere: Spot[][];
}

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name);

/** `without`: a folder that is itself moved, which can't go in itself. */
export function moveChoices(folders: Folder[], from: string | null, query = "", without: string | null = null): MoveChoices {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const spots = (workspace: Folder): Spot[] =>
    folderFamily(folders, workspace.id)
      .map((folder) => ({ folder, around: folderPath(folders, folder.id) }))
      .filter(({ around }) => !without || !around.some(({ id }) => id === without))
      .filter(({ folder }) => words.every((word) => folder.name.toLowerCase().includes(word)))
      .map(({ folder, around }) => ({
        folder,
        depth: around.length - 1,
        path: around
          .slice(0, -1)
          .map(({ name }) => name)
          .join(" / "),
      }));
  const own = folderPath(folders, from)[0];
  return {
    here: own ? spots(own) : [],
    elsewhere: folders
      .filter((folder) => !folder.parent_id && folder !== own)
      .sort((a, b) => Number(!!a.team_id) - Number(!!b.team_id) || byName(a, b))
      .map(spots)
      .filter((each) => each.length > 0),
  };
}
