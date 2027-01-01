import type { Folder } from "@/lib/api";
import { researchOf } from "@/lib/folder-path";

export type FolderOption = { folder: Folder; depth: number };

/** The folders of the workspace that one is in, then the other workspaces by name. */
export function choicesFrom(options: FolderOption[], folderId: string | null): { own: FolderOption[]; others: Folder[] } {
  const folders = options.map(({ folder }) => folder);
  const workspace = researchOf(folders, folderId);
  return {
    own: workspace ? options.filter(({ folder }) => researchOf(folders, folder.id) === workspace) : [],
    others: folders.filter((folder) => !folder.parent_id && folder.id !== workspace),
  };
}

/** What a select offers for where something goes, from where it is. */
export function FolderChoices({ options, from }: { options: FolderOption[]; from: string | null }) {
  const { own, others } = choicesFrom(options, from);
  return (
    <>
      {!own.length && <option value="">Unfiled</option>}
      {own.length > 0 && (
        <optgroup label="In this workspace">
          {own.map(({ folder, depth }) => (
            <option key={folder.id} value={folder.id}>
              {"\u2003".repeat(depth)}
              {folder.name}
            </option>
          ))}
        </optgroup>
      )}
      {(own.length > 0 || others.length > 0) && (
        <optgroup label={own.length ? "In another workspace" : "Workspaces"}>
          {others.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
          {own.length > 0 && <option value="">Unfiled</option>}
        </optgroup>
      )}
    </>
  );
}
