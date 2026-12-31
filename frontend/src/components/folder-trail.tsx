"use client";

import Link from "next/link";

import type { Folder, PaperInTeam } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { useFolders } from "@/lib/notebook-store";

import { ChevronRight, FolderIcon, PeopleIcon } from "./icons";

interface Level {
  name: string;
  href: string;
  team?: boolean;
}

const UNFILED: Level = { name: "Unfiled", href: "/?view=unfiled" };
const NO_PLACES: PaperInTeam[] = [];

/** Where a paper is kept: the path to its folder, and one for each team folder it is in. */
export function pathsOf(folders: Folder[], folderId: string | null, places: PaperInTeam[], loose = UNFILED): Level[][] {
  const own = folderPath(folders, folderId).map((folder) => ({ name: folder.name, href: `/?folder=${folder.id}` }));
  const paths: Level[][] = [
    ...(own.length ? [own] : []),
    ...places.map((place) => {
      // A team has no page of its own, so its name leads to the folder it shares the paper in.
      const href = `/?team-folder=${place.team_paper.folder_id}`;
      return [{ name: place.team_name, href, team: true }, { name: place.folder_name, href }];
    }),
  ];
  return folderId || paths.length ? paths : [[loose]];
}

/** The path bar over a paper's title or in a notebook's bar, as in the Finder. The levels in the middle give way first. */
export function PathBar({ path }: { path: Level[] }) {
  return (
    <ol className="pathBar">
      {path.map(({ name, href, team }, depth) => (
        <li key={depth} className={depth > 0 && depth < path.length - 1 ? "middle" : undefined}>
          {depth > 0 && <ChevronRight className="pathArrow" />}
          {/* The levels before it may be left out for want of room. */}
          <Link href={href} title={path.slice(0, depth + 1).map((level) => level.name).join(" › ")}>
            {team ? <PeopleIcon /> : <FolderIcon />}
            <span>{name}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

/** `loose` is where something in no folder is found. */
export function FolderTrail({ folderId, places = NO_PLACES, loose }: { folderId: string | null; places?: PaperInTeam[]; loose?: Level }) {
  const folders = useFolders(folderId);
  return (
    <nav className="folderTrail" aria-label="Folder">
      {pathsOf(folders, folderId, places, loose).map((path, index) => (
        <PathBar key={index} path={path} />
      ))}
    </nav>
  );
}
