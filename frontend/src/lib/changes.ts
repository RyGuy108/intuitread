import type { ChangeDone, ListMessage } from "./api";

/** What the AI deleted is kept for this long (KEPT_DAYS in the API). */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The answers in a conversation whose changes can still be undone, the latest first, each with what was asked. */
export function undoableChanges(messages: ListMessage[], now: number): Array<{ asked: string; answer: ListMessage }> {
  return messages
    .flatMap((answer, index) => {
      const { changes } = answer.extra;
      const recent = now - Date.parse(answer.created_at) < KEPT_MS;
      return changes?.can_undo && !changes.undone && recent ? [{ asked: messages[index - 1]?.content ?? "", answer }] : [];
    })
    .reverse();
}

/**
 * Where each line about a change leads, or null: once per folder or map, on the last line about
 * it, and nowhere for the page the reader is on.
 */
export function changeLinks(done: ChangeDone[], here: string): Array<string | null> {
  const places = done.map(({ folder_id, map_id }) =>
    map_id ? { page: `reading-maps/${map_id}`, href: `/?map=${map_id}` } : folder_id ? { page: `folders/${folder_id}`, href: `/?folder=${folder_id}` } : null,
  );
  return places.map((place, index) =>
    !place || place.page === here || places.slice(index + 1).some((later) => later?.page === place.page) ? null : place.href,
  );
}
