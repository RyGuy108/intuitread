"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { client, type Folder, type PaperInTeam } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";

import { ChevronRight, FolderIcon, PeopleIcon } from "./icons";

interface Level {
  name: string;
  href: string;
  team?: boolean;
}

/** Where a paper is kept: the path to its folder, and one for each team folder it is in. */
export function pathsOf(folders: Folder[], folderId: string | null, places: PaperInTeam[]): Level[][] {
  const own = folderPath(folders, folderId).map((folder) => ({ name: folder.name, href: `/?folder=${folder.id}` }));
  const paths: Level[][] = [
    ...(own.length ? [own] : []),
    ...places.map((place) => {
      // A team has no page of its own, so its name leads to the folder it shares the paper in.
      const href = `/?team-folder=${place.team_paper.folder_id}`;
      return [{ name: place.team_name, href, team: true }, { name: place.folder_name, href }];
    }),
  ];
  return folderId || paths.length ? paths : [[{ name: "Unfiled", href: "/?view=unfiled" }]];
}

/** The path bar over a paper's title, as in the Finder. The levels in the middle give way first. */
export function PathBar({ path }: { path: Level[] }) {
  return (
    <ol className="pathBar">
      {path.map(({ name, href, team }, depth) => (
        <li key={depth} className={depth > 0 && depth < path.length - 1 ? "middle" : undefined}>
          {depth > 0 && <ChevronRight className="pathArrow" />}
          <Link href={href} title={name}>
            {team ? <PeopleIcon /> : <FolderIcon />}
            <span>{name}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

export function FolderTrail({ folderId, places }: { folderId: string | null; places: PaperInTeam[] }) {
  const [folders, setFolders] = useState<Folder[]>([]);
  // Again when the paper moves, as it may have moved to a folder made just now.
  useEffect(() => {
    if (!folderId) return;
    let cancelled = false;
    client.folders().then((found) => !cancelled && setFolders(found), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [folderId]);

  return (
    <nav className="folderTrail" aria-label="Folder">
      {pathsOf(folders, folderId, places).map((path, index) => (
        <PathBar key={index} path={path} />
      ))}
    </nav>
  );
}
