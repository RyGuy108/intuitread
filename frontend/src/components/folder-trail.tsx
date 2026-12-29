"use client";

import Link from "next/link";
import { Fragment, useEffect, useState } from "react";

import { client, type Folder, type PaperInTeam } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";

/** Where the paper is kept, like a file path: its folder, and any team folders it is in. */
export function FolderTrail({ folderId, places }: { folderId: string | null; places: PaperInTeam[] }) {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  // Again when the paper moves, as it may have moved to a folder made just now.
  useEffect(() => {
    if (!folderId) return;
    let cancelled = false;
    client.folders().then((found) => !cancelled && setFolders(found), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [folderId]);

  const own = folderPath(folders ?? [], folderId).map((f) => ({ name: f.name, href: `/?folder=${f.id}` }));
  const trails = [
    ...(own.length ? [own] : []),
    ...places.map((place) => [{ name: place.team_name }, { name: place.folder_name, href: `/?team-folder=${place.team_paper.folder_id}` }]),
  ];
  if (!folderId && !trails.length) trails.push([{ name: "Unfiled", href: "/?view=unfiled" }]);

  return (
    <nav className="folderTrail" aria-label="Folder" title={trails.map((trail) => trail.map((f) => f.name).join(" / ")).join(", ")}>
      {trails.map((trail, index) => (
        <Fragment key={index}>
          {index > 0 && <span aria-hidden>·</span>}
          {trail.map((folder: { name: string; href?: string }, depth) => (
            <Fragment key={depth}>
              {depth > 0 && <span aria-hidden>/</span>}
              {folder.href ? <Link href={folder.href}>{folder.name}</Link> : <span>{folder.name}</span>}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </nav>
  );
}
