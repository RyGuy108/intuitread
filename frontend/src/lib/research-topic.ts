import type { Folder, ResearchTopic } from "./api";

import { folderPath } from "./folder-path";

/** The topic in a few words: what the folder is for or, without one, why the paper was saved. */
export const topicName = (topic: ResearchTopic) => topic.topic || topic.why;

/** Whether something was written for another topic than the reader's topic now, or for none. */
export function otherTopic(written: ResearchTopic | null | undefined, now: ResearchTopic | null): boolean {
  return (written?.topic ?? "") !== (now?.topic ?? "") || (written?.why ?? "") !== (now?.why ?? "");
}

/** What a folder's topic becomes: the question typed or, without one, null to go by the folder's
 * name (or the question of a folder around it) and "" for no topic at all. */
export function chosenTopic(text: string, fallBack: boolean): string | null {
  return text.trim() || (fallBack ? null : "");
}

/** A research question, and the folder it was written for. */
export interface FolderQuestion {
  text: string;
  folder: Folder;
}

/** The question that a folder's papers are read for: its own, or that of the nearest folder around
 * it. Null when nobody wrote one, or it was turned off. A folder's name alone is not a question. */
export function folderQuestion(folders: Folder[], id: string | null): FolderQuestion | null {
  const nearest = folderPath(folders, id).findLast((folder) => folder.topic !== null);
  return nearest?.topic ? { text: nearest.topic, folder: nearest } : null;
}

/** Every question the reader wrote, once each. */
export function writtenQuestions(folders: Folder[]): FolderQuestion[] {
  const seen = new Set<string>();
  return folders.flatMap((folder) => {
    const text = folder.topic?.trim() ?? "";
    if (!text || seen.has(text.toLowerCase())) return [];
    seen.add(text.toLowerCase());
    return [{ text, folder }];
  });
}
