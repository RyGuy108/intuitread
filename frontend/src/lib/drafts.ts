/**
 * Notes being written, kept in this browser until they are saved or cancelled, so a reload, a
 * closed tab or a click elsewhere on the page never throws away what was typed.
 */
const PREFIX = "intuitread.draft";

export const highlightDraft = (id: string) => `${PREFIX}.highlight.${id}`;
export const marginDraft = (id: string) => `${PREFIX}.margin.${id}`;
/** A margin note that has not been saved once yet: one per page of a paper. */
export const newMarginDraft = (paperId: string, page: number) => `${PREFIX}.new.${paperId}.${page}`;

export function readDraft(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // storage is blocked
  }
}

/** Keep `text`, or forget the draft when it says no more than what is already saved. */
export function keepDraft(key: string, text: string, saved = ""): void {
  try {
    if (text.trim() === saved.trim()) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, text);
  } catch {
    // storage is full or blocked: the note is still on screen
  }
}

export const dropDraft = (key: string) => keepDraft(key, "");

export interface NewNote {
  y: number;
  text: string;
}

export function readNewNote(key: string): NewNote | null {
  try {
    const saved = JSON.parse(readDraft(key) ?? "null") as Partial<NewNote> | null;
    return saved && typeof saved.y === "number" && typeof saved.text === "string" && saved.text.trim()
      ? { y: Math.min(0.98, Math.max(0, saved.y)), text: saved.text }
      : null;
  } catch {
    return null;
  }
}

export const keepNewNote = (key: string, note: NewNote) => keepDraft(key, note.text.trim() ? JSON.stringify(note) : "");
