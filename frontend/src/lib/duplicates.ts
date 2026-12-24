import type { DuplicateCopy, DuplicateGroup } from "./api";

const KEY = "intuitread.duplicates.kept";

/** A group of copies, whatever order they come in. */
export const groupKey = (group: DuplicateGroup) =>
  group.copies
    .map((copy) => copy.paper.id)
    .sort()
    .join(" ");

/** The groups the reader said to leave as they are, in this browser. */
export function leftAlone(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function leaveAlone(key: string): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...new Set([...leftAlone(), key])]));
  } catch {
    // Storage is blocked: the notice comes back on the next visit.
  }
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What the reader has done in a copy: "2 highlights, 1 margin note, 6 chat messages". */
export function workIn(copy: DuplicateCopy): string {
  const work = [
    copy.highlights && count(copy.highlights, "highlight"),
    copy.margin_notes && count(copy.margin_notes, "margin note"),
    copy.messages && count(copy.messages, "chat message"),
    copy.has_summary && "your summary",
  ].filter(Boolean);
  return work.join(", ") || "no notes or chat";
}
