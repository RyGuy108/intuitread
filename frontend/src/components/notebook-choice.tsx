"use client";

import { useMemo, useState } from "react";

import { folderPath } from "@/lib/folder-path";
import { folders as folderStore, notebooks, startNotebook } from "@/lib/notebook-store";

import { NotebookIcon } from "./icons";
import { OpenList } from "./open-list";

/** Which notebook to write in beside a paper: a new one in its folder, or one there is already. */
export function NotebookChoice({
  folderId,
  onChoose,
  onError,
}: {
  /** The folder of the paper. */
  folderId: string | null;
  onChoose: (notebookId: string) => void;
  onError: (caught: unknown) => void;
}) {
  const all = notebooks.use();
  const folders = folderStore.use();
  const [starting, setStarting] = useState(false);
  const entries = useMemo(() => (all ?? []).map((each) => ({ id: each.id, title: each.title || "Untitled notebook", by: "", folderId: each.folder_id })), [all]);
  const folder = folderPath(folders ?? [], folderId).at(-1)?.name;
  const start = () => {
    setStarting(true);
    startNotebook("", folderId)
      .then((made) => onChoose(made.id), onError)
      .finally(() => setStarting(false));
  };
  return (
    <div className="nbChoice">
      <button type="button" className="button primary" onClick={start} disabled={starting}>
        <NotebookIcon /> New notebook
      </button>
      {folders && <p className="hint">{folder ? `Kept in ${folder}, with this paper.` : "In no folder, like this paper."}</p>}
      {!!all?.length && (
        <>
          <h3>Open existing</h3>
          <OpenList
            entries={entries}
            folders={folders ?? []}
            folderId={folderId}
            loading={!folders}
            label="Notebooks"
            placeholder="Type a part of the name or folder"
            onOpen={(id) => onChoose(id)}
          />
        </>
      )}
    </div>
  );
}
