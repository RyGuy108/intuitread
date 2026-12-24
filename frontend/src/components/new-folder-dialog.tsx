"use client";

import { useState } from "react";

import type { Folder } from "@/lib/api";

import { Close } from "./icons";
import { paperCount } from "./paper-selection";

/** Name a new folder and pick where it goes. Stays open, with the reason, if it can't be made. */
export function NewFolderDialog({
  options,
  initialParent,
  moving,
  onCreate,
  onClose,
}: {
  options: Array<{ folder: Folder; depth: number }>;
  /** The folder it starts out inside, or null for the top level. */
  initialParent: string | null;
  /** How many papers go into the folder once it is made. */
  moving: number;
  onCreate: (name: string, parentId: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState(initialParent ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Focus goes back to the button that opened this.
  const [opener] = useState(() => document.activeElement);

  function close() {
    onClose();
    if (opener instanceof HTMLElement) opener.focus();
  }

  async function create() {
    if (!name.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onCreate(name.trim(), parent || null);
      close();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <div
      className="modalBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="detailsDialog folderDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-folder-title"
        aria-describedby="new-folder-about"
        onKeyDown={(event) => {
          // The list behind has keys of its own, such as Delete for the selected papers.
          event.stopPropagation();
          if (event.key === "Escape") close();
        }}
      >
        <div className="equationHead">
          <h2 id="new-folder-title">New folder</h2>
          <button type="button" className="iconButton small" onClick={close} aria-label="Close">
            <Close />
          </button>
        </div>
        <p id="new-folder-about" className="folderAbout">
          {moving > 0
            ? `The ${moving === 1 ? "selected paper moves" : `${paperCount(moving)} you selected move`} into it as soon as it is made.`
            : "Folders keep the papers for one topic or project together. To file a paper, select it and choose Move to, or drag its title onto a folder. Papers you add while a folder is open go into it."}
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
            <input autoFocus value={name} maxLength={120} placeholder="For example, Thesis chapter 2" onChange={(event) => setName(event.target.value)} />
          </label>
          {options.length > 0 && (
            <label className="wide">
              Location
              <select value={parent} onChange={(event) => setParent(event.target.value)}>
                <option value="">Top level</option>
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
            <button type="button" className="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="button primary" disabled={saving || !name.trim()}>
              {moving > 0 ? "Create and move" : "Create folder"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
