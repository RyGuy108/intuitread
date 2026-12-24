import { client, type ConnectedPassage, type Connection, type Level, type Nearby, type Relation } from "./api";

/** The passage a reader wants to connect to their other papers. */
export interface Selected {
  text: string;
  page: number;
}

/** What is known so far: the passages come at once, the AI's reading of them some seconds later. */
export interface Connected {
  nearby: Nearby | null;
  connections: Connection[] | null;
  error: string | null;
}

/** In the order they are shown: what may change the reader's mind comes first. */
export const RELATIONS: Array<{ relation: Relation; label: string }> = [
  { relation: "contradicts", label: "Contradicts it" },
  { relation: "agrees", label: "Agrees with it" },
  { relation: "defines", label: "Defines its terms" },
  { relation: "adds", label: "Adds to it" },
];

export function byRelation(connections: Connection[]): Array<{ label: string; found: Connection[] }> {
  return RELATIONS.map(({ relation, label }) => ({ label, found: connections.filter((c) => c.relation === relation) })).filter(
    ({ found }) => found.length > 0,
  );
}

const key = (passage: ConnectedPassage) => `${passage.paper_id} ${passage.page_number} ${passage.quote}`;

/** The passages with the same words that the AI did not pick out. */
export function otherPassages(nearby: Nearby | null, connections: Connection[] | null): ConnectedPassage[] {
  const picked = new Set((connections ?? []).map((c) => key(c.passage)));
  return (nearby?.passages ?? []).filter((passage) => !picked.has(key(passage)));
}

/** A connection as it is kept in the reader's notes, with a link to the other paper. */
export function connectionNote({ note, passage }: Connection): string {
  // A title with brackets would end the link early.
  const title = passage.title.replace(/[[\]|]/g, "");
  const page = passage.page_number ? `, p. ${passage.page_number}` : "";
  return `[[${title}]]${page}: ${note || `“${passage.quote}”`}`;
}

// Kept for this visit: looking at a passage again should neither wait nor cost anything.
const kept = new Map<string, Connected>();
const MAX_KEPT = 30;

const keyOf = (paperId: string, { text }: Selected, level: Level) => `${paperId} ${level} ${text}`;

/**
 * Finds the passages, then has the AI read them: one after the other, as the first is quick and
 * without a passage there is nothing to read. Returns how to stop listening.
 */
export function connect(paperId: string, selected: Selected, level: Level, onChange: (state: Connected) => void): () => void {
  const id = keyOf(paperId, selected, level);
  let state: Connected = kept.get(id) ?? { nearby: null, connections: null, error: null };
  onChange(state);
  if (state.nearby && state.connections) return () => undefined;
  let stopped = false;
  const update = (change: Partial<Connected>) => {
    state = { ...state, ...change };
    if (state.nearby && state.connections) {
      kept.delete(id);
      kept.set(id, state);
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
    }
    if (!stopped) onChange(state);
  };
  client
    .nearby(paperId, selected.text, selected.page)
    .then(async (nearby) => {
      update({ nearby });
      update({ connections: nearby.passages.length ? await client.connect(paperId, selected.text, selected.page, level) : [] });
    })
    .catch((caught: Error) => update({ error: caught.message }));
  return () => {
    stopped = true;
  };
}
