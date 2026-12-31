/**
 * Notes being written, kept in this browser until they are saved or cancelled, so a reload, a
 * closed tab or a click elsewhere on the page never throws away what was typed.
 */
const PREFIX = "intuitread.draft";

export const highlightDraft = (id: string) => `${PREFIX}.highlight.${id}`;
export const marginDraft = (id: string) => `${PREFIX}.margin.${id}`;
/** A margin note that has not been saved once yet: one per page of a paper. */
export const newMarginDraft = (paperId: string, page: number) => `${PREFIX}.new.${paperId}.${page}`;

/** What the reader says about checking AI, in the record of a notebook. */
export const notebookRecordDraft = (notebookId: string) => `${PREFIX}.record.${notebookId}`;

const summaryDraft = (paperId: string) => `${PREFIX}.summary.${paperId}`;

/**
 * Keep the reader's summary until the server has it, with the saved text it was written over and
 * any `sent` text the server may have by now without having said so.
 */
export function keepSummary(paperId: string, text: string, over: string, sent?: string): void {
  try {
    if (text === over && (sent === undefined || sent === over)) window.localStorage.removeItem(summaryDraft(paperId));
    else window.localStorage.setItem(summaryDraft(paperId), JSON.stringify({ text, over, sent }));
  } catch {
    // storage is full or blocked: the summary is still on screen
  }
}

/** Two versions of a summary in one, `theirs` first, unless one already has all of the other. */
export function bothSummaries(theirs: string, mine: string): string {
  if (theirs.includes(mine.trim())) return theirs;
  if (mine.includes(theirs.trim())) return mine;
  return `${theirs.trimEnd()}\n\n---\n\n${mine}`;
}

/**
 * The summary to open with: what was typed here and never reached the server, or else what is
 * saved. When both have changed since, on another computer for example, neither is thrown away.
 */
export function unsavedSummary(paperId: string, saved: string): string {
  try {
    const draft = JSON.parse(readDraft(summaryDraft(paperId)) ?? "null") as {
      text?: unknown;
      over?: unknown;
      sent?: unknown;
    } | null;
    if (typeof draft?.text !== "string" || draft.text === saved) return saved;
    if (draft.over === saved || draft.sent === saved) return draft.text;
    return bothSummaries(saved, draft.text);
  } catch {
    return saved;
  }
}

export function readDraft(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // storage is blocked
  }
}

/** Remember a choice such as the reading level. Without storage it lasts until the page is left. */
export function remember(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage is full or blocked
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
