import type { Folder } from "@/lib/api";

import { FolderIcon } from "./icons";

/** Starts what is in one folder, in a list that goes folder by folder. The folders around it are
 * named too; within one research, the outermost needs no naming. */
export function FolderHead({ path, count, within = true }: { path: Folder[]; count?: number; within?: boolean }) {
  const around = path.slice(within ? 1 : 0, -1);
  return (
    <h3 className="nbFolderHead" title={path.map((folder) => folder.name).join(" › ")}>
      <FolderIcon />
      {!!around.length && <span className="around">{around.map((folder) => folder.name).join(" › ")} ›</span>}
      <span>{path.at(-1)?.name ?? "In no folder"}</span>
      {count !== undefined && <span className="foldCount">{count}</span>}
    </h3>
  );
}
