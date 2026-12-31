"use client";

import { useCallback, useState } from "react";

import type { Folder } from "@/lib/api";
import { folders as folderStore, useFolders } from "@/lib/notebook-store";
import { folderQuestion, type FolderQuestion } from "@/lib/research-topic";

import { ChevronDown } from "./icons";
import { FolderTopicDialog, useQuestionChanged } from "./research-topic";

/** Where the question is shown. Each place remembers on its own whether it is hidden. */
type Place = "reader" | "notebook";
const hiddenKey = (place: Place) => `intuitread.question-hidden.${place}`;

interface QuestionNow {
  /** Null until it is known, and when there is no folder. */
  folder: Folder | null;
  folders: Folder[];
  question: FolderQuestion | null;
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** The research question of a folder, kept up to date when it is changed anywhere on the page. */
function useResearchQuestion(folderId: string | null, place: Place): QuestionNow {
  const folders = useFolders(folderId);
  // Nothing is drawn before the folders arrive, so the server never renders the saved choice.
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(hiddenKey(place)) !== "yes";
    } catch {
      return true;
    }
  });
  useQuestionChanged(useCallback(() => void folderStore.refresh().catch(() => undefined), []));

  return {
    folder: folders.find((folder) => folder.id === folderId) ?? null,
    folders,
    question: folderQuestion(folders, folderId),
    open,
    setOpen: (next) => {
      setOpen(next);
      try {
        window.localStorage.setItem(hiddenKey(place), next ? "no" : "yes");
      } catch {
        // Only this visit remembers it then.
      }
    },
  };
}

/** Shows and hides the question, or offers to write one for a folder that has none. */
function QuestionToggle({ now }: { now: QuestionNow }) {
  const [editing, setEditing] = useState(false);
  if (!now.folder) return null;
  if (now.question) {
    return (
      <button type="button" className="questionToggle" aria-expanded={now.open} onClick={() => now.setOpen(!now.open)}>
        <span>Research question</span>
        <ChevronDown />
      </button>
    );
  }
  return (
    <>
      <button type="button" className="questionToggle" onClick={() => setEditing(true)}>
        <span>Add research question</span>
      </button>
      {editing && <FolderTopicDialog folder={now.folder} folders={now.folders} onClose={() => setEditing(false)} />}
    </>
  );
}

/** The question itself, unless it is hidden. */
function QuestionText({ now }: { now: QuestionNow }) {
  const [editing, setEditing] = useState(false);
  if (!now.question || !now.open) return null;
  return (
    <div className="questionText" role="note" aria-label="Research question">
      <span>{now.question.text}</span>
      <button type="button" className="textButton quiet" onClick={() => setEditing(true)}>
        Change
      </button>
      {editing && (
        <FolderTopicDialog folder={now.question.folder} folders={now.folders} onClose={() => setEditing(false)} />
      )}
    </div>
  );
}

/**
 * A folder's research question, which opens and closes: a bar of its own under the reader's header, a small block over
 * the writing in a notebook. Nothing without a folder. Someone who turned the question off is not asked again; the
 * folder's menu still has it.
 */
export function ResearchQuestion({ folderId, place }: { folderId: string | null; place: Place }) {
  const now = useResearchQuestion(folderId, place);
  if (!now.folder || (!now.question && now.folder.topic === "")) return null;
  return (
    <div className="researchQuestion">
      <QuestionToggle now={now} />
      <QuestionText now={now} />
    </div>
  );
}
