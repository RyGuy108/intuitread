import type { ResearchTopic } from "./api";

/** The topic in a few words: what the folder is for or, without one, why the paper was saved. */
export const topicName = (topic: ResearchTopic) => topic.topic || topic.why;

/** Whether something was written for another topic than the reader's topic now, or for none. */
export function otherTopic(written: ResearchTopic | null | undefined, now: ResearchTopic | null): boolean {
  return (written?.topic ?? "") !== (now?.topic ?? "") || (written?.why ?? "") !== (now?.why ?? "");
}

/** What a folder's topic becomes. Null goes by the folder's name, and "" is no topic. */
export function chosenTopic(wanted: boolean, text: string): string | null {
  if (!wanted) return "";
  return text.trim() || null;
}
