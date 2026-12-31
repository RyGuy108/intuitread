import type { KnownReference, WantedWork } from "./api";
import { offsetX, type LinkReader, type PageLink, type TextLine } from "./references";
import type { PageSize } from "./pdf";

/** A citation the reader wants to check: what it points at, and where it stands. */
export interface CitedPlace {
  /** The paper that cites. */
  paperId: string;
  /** The entry of its reference list. */
  reference: string;
  /** Lines of the page around the citation, and where in them it starts. */
  context?: string;
  at?: number;
  /** The sentence itself, when it is a passage shown already. */
  claim?: string;
}

const LINES_BEFORE = 14;
const LINES_AFTER = 10;
/** Longer than any entry: what the server takes. */
const MAX_ENTRY = 3000;

/** The lines around a citation and where it starts in them, or null when no line is under it. */
export function citationContext(lines: TextLine[], link: PageLink, size: PageSize): { context: string; at: number } | null {
  const left = link.rect.x * size.width;
  const right = left + link.rect.w * size.width;
  const top = link.rect.y * size.height;
  const bottom = top + link.rect.h * size.height;
  let found = -1;
  let most = 0;
  lines.forEach((line, index) => {
    const high = Math.min(line.bottom, bottom) - Math.max(line.top, top);
    const wide = Math.min(line.right, right) - Math.max(line.left, left);
    // The box of a link often reaches into the line above: the line it covers most is meant.
    if (wide > 0 && high > most) [found, most] = [index, high];
  });
  if (found < 0) return null;
  const line = lines[found];
  let offset = 0;
  while (offset < line.text.length && (offsetX(line, offset) + offsetX(line, offset + 1)) / 2 < left) offset += 1;
  const first = Math.max(0, found - LINES_BEFORE);
  const before = lines.slice(first, found).map((each) => `${each.text}\n`);
  return {
    context: before.join("") + lines.slice(found, found + LINES_AFTER + 1).map((each) => each.text).join("\n"),
    at: before.join("").length + offset,
  };
}

/** Which entry of the reference list each citation in the paper points at. */
export async function citedEntries(reader: LinkReader): Promise<Map<PageLink, string>> {
  const links = reader.index.pages.flat().filter((link) => !link.url && !link.object);
  const targets = await Promise.all(links.map((link) => reader.target(link)));
  const entries = new Map<PageLink, string>();
  links.forEach((link, index) => {
    const text = targets[index]?.text;
    if (text) entries.set(link, text.slice(0, MAX_ENTRY));
  });
  return entries;
}

const READ = { read: "you have read it", in_progress: "you have started it", not_started: "not read yet" } as const;

/** What the library knows of a cited work, for the note under its citation. */
export function knownNote(known: KnownReference): string {
  const others = `${known.cited_by} of your other papers`;
  if (known.paper_id) {
    const status = known.reading_status ? `, ${READ[known.reading_status]}` : "";
    return `In your library${status}${known.cited_by > 1 ? `. Cited by ${others}` : ""}`;
  }
  if (!known.cited_by) return "Not in your library";
  return `Not in your library. Cited by ${known.cited_by === 1 ? "one of your other papers" : others}`;
}

/** How a citation is marked in the text: the works teammates shared notes on, those the reader has, and those their
 *  papers share. */
export function markOf(known: KnownReference | undefined): "team" | "owned" | "shared" | null {
  if (known?.team_notes.length) return "team";
  if (known?.paper_id) return "owned";
  return known && known.cited_by >= 2 ? "shared" : null;
}

const KEY = "intuitread.wanted.dismissed";

/** A work, however two papers spell it. */
export const workKey = (work: WantedWork) =>
  work.title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .slice(0, 80);

/** The works the reader said they don't want, in this browser. */
export function unwanted(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function dismissWork(key: string): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...new Set([...unwanted(), key])]));
  } catch {
    // Storage is blocked: the work is listed again on the next visit.
  }
}
