"use client";

import { useCallback, useEffect, useState } from "react";

import { client, type Folder } from "@/lib/api";
import { folderQuestion, type FolderQuestion } from "@/lib/research-topic";

import { ChevronDown } from "./icons";
import { FolderTopicDialog, useQuestionChanged } from "./research-topic";

/** Where the question is shown. Each place remembers on its own whether it is hidden. */
type Place = "reader" | "notebook";
const hiddenKey = (place: Place) => `intuitread.question-hidden.${place}`;

export interface QuestionNow {
  /** Null until it is known, and when there is no folder. */
  folder: Folder | null;
  folders: Folder[];
  question: FolderQuestion | null;
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** The research question of a folder, kept up to date when it is changed anywhere on the page. */
export function useResearchQuestion(folderId: string | null, place: Place): QuestionNow {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [asked, setAsked] = useState(0);
  // Nothing is drawn before the folders arrive, so the server never renders the saved choice.
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(hiddenKey(place)) !== "yes";
    } catch {
      return true;
    }
  });
  useQuestionChanged(useCallback(() => setAsked((count) => count + 1), []));
  useEffect(() => {
    if (!folderId) return;
    let current = true;
    client.folders().then((found) => current && setFolders(found), () => undefined);
    return () => {
      current = false;
    };
  }, [folderId, asked]);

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
export function QuestionToggle({ now }: { now: QuestionNow }) {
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
  // Someone who turned it off is not asked again. The folder's menu still has it.
  if (now.folder.topic === "") return null;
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
export function QuestionText({ now }: { now: QuestionNow }) {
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

/** A folder's research question as one small block that opens and closes. Empty without a folder. */
export function ResearchQuestion({ folderId, place }: { folderId: string | null; place: Place }) {
  const now = useResearchQuestion(folderId, place);
  if (!now.folder) return null;
  return (
    <div className="researchQuestion">
      <QuestionToggle now={now} />
      <QuestionText now={now} />
    </div>
  );
}
