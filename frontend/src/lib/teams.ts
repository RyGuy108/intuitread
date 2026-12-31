import { fileName, saveFile } from "./save-file";
import type { PaperInTeam, SharedKind, SharedNote, TeamNotesOn, TeamPaper } from "./api";

/** How many colors tell people apart on a page (--person-1 and up in globals.css). */
const PERSON_COLORS = 6;

/** A person keeps the same color on every paper and for every member. */
export function personColor(userId: string): string {
  let hash = 0;
  for (const letter of userId) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return `var(--person-${(hash % PERSON_COLORS) + 1})`;
}

export const replyCount = ({ replies }: SharedNote) => `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`;

export const KIND_LABEL: Record<SharedKind, string> = {
  highlight: "Highlight",
  margin_note: "Margin note",
  summary: "Summary",
  answer: "AI answer",
};

/** Summaries first, to compare; then the notes in the order of the paper; answers last. */
export function inReadingOrder(notes: SharedNote[]): SharedNote[] {
  const rank = (note: SharedNote) => (note.kind === "summary" ? 0 : note.kind === "answer" ? 2 : 1);
  const height = (note: SharedNote) => note.y ?? note.rects[0]?.y ?? 0;
  return [...notes].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.page_number ?? 0) - (b.page_number ?? 0) ||
      height(a) - height(b) ||
      a.created_at.localeCompare(b.created_at),
  );
}

/** "Bo and Cy in Vision lab shared 3 notes on this" */
export function sharedOn({ names, team_name, notes }: TeamNotesOn): string {
  const who = names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(" and ");
  return `${who} in ${team_name} shared ${notes === 1 ? "a note" : `${notes} notes`} on this`;
}

/** Where to read them. */
export const teamNotesHref = ({ folder_id, team_paper_id }: TeamNotesOn) =>
  `/?${new URLSearchParams({ "team-folder": folder_id, notes: team_paper_id })}`;

/** Whether one of the viewer's notes is shared there, as the share to take back. */
export const shareOf = (place: PaperInTeam, kind: SharedKind, noteId: string): SharedNote | undefined =>
  place.notes.find((note) => note.mine && note.kind === kind && note.note_id === noteId);

const quoted = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

function noteMarkdown(note: SharedNote): string {
  const page = note.page_number ? `, p. ${note.page_number}` : "";
  const parts = [`**${note.name}** (${KIND_LABEL[note.kind].toLowerCase()}${page})`];
  if (note.quote) parts.push(quoted(note.quote));
  if (note.question) parts.push(`Question: ${note.question}`);
  if (note.text.trim()) parts.push(note.text.trim());
  if (note.replies.length)
    parts.push(note.replies.map((reply) => `- ${reply.name}: ${reply.text.trim().replace(/\n/g, "\n  ")}`).join("\n"));
  return parts.join("\n\n");
}

function reference({ authors, year, venue, doi, arxiv_id }: TeamPaper): string {
  const link = doi ? `https://doi.org/${doi}` : arxiv_id ? `https://arxiv.org/abs/${arxiv_id}` : null;
  return [authors.join(", "), year, venue, link].filter(Boolean).join(". ");
}

/** What a team has shared on some papers, as one Markdown file. */
export function teamNotesMarkdown(heading: string, places: PaperInTeam[]): string {
  const papers = places
    .filter((place) => place.notes.length)
    .map((place) => {
      const details = reference(place.team_paper);
      return [`## ${place.team_paper.title}`, ...(details ? [details] : []), ...(place.team_paper.why ? [`Why it matters: ${place.team_paper.why}`] : []), ...inReadingOrder(place.notes).map(noteMarkdown)].join(
        "\n\n",
      );
    });
  return `${[`# ${heading}`, ...papers].join("\n\n")}\n`;
}

export const saveMarkdown = (name: string, text: string) => saveFile(fileName(name, "md"), text, "text/markdown");
