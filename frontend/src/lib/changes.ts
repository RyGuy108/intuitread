import type { ChangeDone, ListMessage, ProposedStep } from "./api";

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
 * Where each line about a change leads, or null: once per folder, on the last line about it, and nowhere for the page the reader is on.
 */
export function changeLinks(done: ChangeDone[], here: string): Array<string | null> {
  const places = done.map(({ folder_id }) =>
    folder_id ? { page: `folders/${folder_id}`, href: `/?folder=${folder_id}` } : null,
  );
  return places.map((place, index) =>
    !place || place.page === here || places.slice(index + 1).some((later) => later?.page === place.page) ? null : place.href,
  );
}

/** What can be ticked of a proposed step: each thing it moves, or the step itself. */
export const partsOf = (step: ProposedStep): string[] => (step.items.length ? step.items.map((item) => item.id) : [step.id]);

/**
 * What is ticked after ticking or clearing these parts. Ticking something that goes into a new
 * folder ticks the folder as well, and clearing a new folder clears all that was to go into it.
 */
export function ticked(steps: ProposedStep[], now: ReadonlySet<string>, parts: string[], on: boolean): Set<string> {
  const next = new Set(now);
  const waiting = [...parts];
  for (let part = waiting.pop(); part !== undefined; part = waiting.pop()) {
    const id = part;
    if (next.has(id) === on) continue;
    if (on) next.add(id);
    else next.delete(id);
    if (on) waiting.push(...(steps.find((step) => partsOf(step).includes(id))?.needs ?? []));
    else waiting.push(...steps.filter((step) => step.needs.includes(id)).flatMap(partsOf));
  }
  return next;
}
