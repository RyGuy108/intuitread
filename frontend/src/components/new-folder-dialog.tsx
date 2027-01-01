"use client";

import { useState } from "react";

import type { Folder } from "@/lib/api";

import { Dialog } from "./dialog";
import { paperCount } from "./paper-selection";

/** Name a new folder and pick where it goes. Stays open, with the reason, if it can't be made. */
export function NewFolderDialog({
  options,
  initialParent,
  workspace = false,
  moving,
  loose = false,
  onCreate,
  onClose,
}: {
  /** The folders of the workspace. */
  options: Array<{ folder: Folder; depth: number }>;
  /** The folder it starts out inside. Null for a workspace. */
  initialParent: string | null;
  /** A workspace is asked for: it is in no other folder. */
  workspace?: boolean;
  /** How many papers go into the folder once it is made. */
  moving: number;
  /** Everything that is in no workspace goes into it. */
  loose?: boolean;
  onCreate: (name: string, parentId: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState(initialParent ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (!name.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onCreate(name.trim(), parent || null);
      onClose();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <Dialog title={workspace ? "New workspace" : "New folder"} className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        {loose
          ? "Everything in Unfiled moves into it: papers, notebooks, websites and literature reviews."
          : moving > 0
          ? `The ${moving === 1 ? "selected paper moves" : `${paperCount(moving)} you selected move`} into it as soon as it is made.`
          : workspace
            ? "A workspace is for one project. Its folders, papers, notebooks, literature reviews and open tabs stay together, apart from those of the others."
            : "Folders sort what is in a workspace. To file a paper, select it and choose Move to, or drag its title onto a folder. Papers you add while a folder is open go into it."}
      </p>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="wide">
          Name
          <input autoFocus value={name} maxLength={120} placeholder={workspace ? "For example, LLM reasoning" : "For example, Related work"} onChange={(event) => setName(event.target.value)} />
        </label>
        {!workspace && options.length > 0 && (
          <label className="wide">
            Location
            <select value={parent} onChange={(event) => setParent(event.target.value)}>
              {options.map(({ folder, depth }) => (
                <option key={folder.id} value={folder.id}>
                  {"\u2003".repeat(depth)}Inside {folder.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p className="error wide" role="alert">
            {error}
          </p>
        )}
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={saving || !name.trim()}>
            {moving > 0 || loose ? "Create and move" : workspace ? "Create workspace" : "Create folder"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
