/** Which papers of a team's review to show, and what its members say about them. */

import type { TeamReviewPaper } from "./api";
import { bandOf } from "./review";

/** "mine": handed to the viewer and not decided on yet; "split": members disagree. */
export type TeamBand = "mine" | "relevant" | "related" | "out" | "kept" | "split";

export function inTeamBand(paper: TeamReviewPaper, band: TeamBand, me: string): boolean {
  if (band === "mine") return paper.assigned.includes(me) && !paper.decision;
  if (band === "kept") return paper.verdict === "keep";
  if (band === "split") return paper.verdict === "split";
  return bandOf(paper) === band;
}

export function teamBandCounts(papers: TeamReviewPaper[], me: string): Record<TeamBand, number> {
  const count = (band: TeamBand) => papers.filter((paper) => inTeamBand(paper, band, me)).length;
  return { mine: count("mine"), relevant: count("relevant"), related: count("related"), out: count("out"), kept: count("kept"), split: count("split") };
}

/** "Ada keeps it. Bo and Cy skip it. Waiting for Dee." Nothing while the paper waits for the viewer,
 * so that they decide without being swayed. */
export function callsInWords(paper: TeamReviewPaper, names: Map<string, string>, me: string): string {
  if (inTeamBand(paper, "mine", me)) return "";
  const name = (id: string, known: string) => (id === me ? "You" : known);
  const list = (people: string[]) => {
    // "You" first, as one says it.
    const sorted = [...people].sort((a, b) => Number(b === "You") - Number(a === "You"));
    return sorted.length > 1 ? `${sorted.slice(0, -1).join(", ")} and ${sorted.at(-1)}` : sorted[0];
  };
  const say = (decision: "keep" | "skip") => {
    const people = paper.calls.filter((call) => call.decision === decision).map((call) => name(call.user_id, call.name));
    if (!people.length) return null;
    const one = people.length === 1 && people[0] !== "You";
    return `${list(people)} ${decision}${one ? "s" : ""} it.`;
  };
  const waiting = paper.assigned
    .filter((id) => !paper.calls.some((call) => call.user_id === id))
    .map((id) => names.get(id) ?? "")
    .filter(Boolean);
  return [say("keep"), say("skip"), waiting.length ? `Waiting for ${list(waiting)}.` : null].filter(Boolean).join(" ");
}

/** How far a member is with the papers handed to them. */
export function progressOf(papers: TeamReviewPaper[], person: string): { done: number; total: number } {
  const theirs = papers.filter((paper) => paper.assigned.includes(person));
  return { done: theirs.filter((paper) => paper.calls.some((call) => call.user_id === person)).length, total: theirs.length };
}

/** Papers the team keeps that are not in its folder yet and can be fetched. */
export const toFetch = (papers: TeamReviewPaper[]): TeamReviewPaper[] =>
  papers.filter((paper) => paper.verdict === "keep" && !paper.team_paper_id && (paper.library_paper_id || paper.link));
