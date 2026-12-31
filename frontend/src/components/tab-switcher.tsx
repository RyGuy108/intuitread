"use client";

import type { Folder } from "@/lib/api";
import type { Entry } from "@/lib/open-list";

import { Dialog } from "./dialog";
import { OpenList } from "./open-list";

/** Going to a notebook or paper by typing a part of its name, or starting a notebook with that name. */
export function TabSwitcher({
  beside,
  onOpen,
  onNew,
  onClose,
  ...list
}: {
  entries: Entry[];
  folders: Folder[];
  /** The folder of what is in use. */
  folderId: string | null;
  loading: boolean;
  /** What was in use before. */
  before?: string;
  /** Whether it was asked for beside the one in use. */
  beside: boolean;
  onOpen: (id: string, beside: boolean) => void;
  onNew: (title: string, beside: boolean) => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={beside ? "Open beside this" : "Go to a notebook or paper"} className="tabSwitcher" onClose={onClose}>
      <OpenList
        {...list}
        autoFocus
        label="Notebooks and papers"
        placeholder="Type a part of the name, an author or a folder"
        onOpen={(id, asBeside) => {
          onClose();
          onOpen(id, beside || asBeside);
        }}
        onNew={(title, asBeside) => {
          onClose();
          onNew(title, beside || asBeside);
        }}
      />
      {!beside && <p className="hint">Enter opens it. {commandKey()}+Enter opens it beside this.</p>}
    </Dialog>
  );
}

export const commandKey = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
