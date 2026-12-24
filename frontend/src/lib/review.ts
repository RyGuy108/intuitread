/** Sorting, filtering and grouping for a literature review's papers. */

import type { Review, ReviewPaper } from "./api";

/** Ratings of 7 and up answer the question; 4 to 6 are related; below that is screened out. */
export const RELEVANT = 7;
export const RELATED = 4;

export type Band = "relevant" | "related" | "out" | "kept";
export type Grouping = "relevance" | "theme" | "year";

export function bandOf(paper: ReviewPaper): Exclude<Band, "kept"> {
  if (paper.score !== null && paper.score >= RELEVANT) return "relevant";
  if (paper.score !== null && paper.score >= RELATED) return "related";
  return "out";
}

export function inBand(paper: ReviewPaper, band: Band): boolean {
  return band === "kept" ? paper.decision === "keep" : bandOf(paper) === band;
}

export function bandCounts(papers: ReviewPaper[]): Record<Band, number> {
  const counts: Record<Band, number> = { relevant: 0, related: 0, out: 0, kept: 0 };
  for (const paper of papers) {
    counts[bandOf(paper)] += 1;
    if (paper.decision === "keep") counts.kept += 1;
  }
  return counts;
}

/** Papers whose title, authors, venue, year or screening note has every word typed. */
export function matching(papers: ReviewPaper[], query: string): ReviewPaper[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return papers;
  return papers.filter((paper) => {
    const text =
      `${paper.title} ${paper.authors.join(" ")} ${paper.venue ?? ""} ${paper.year ?? ""} ${paper.reason} ${paper.theme}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** How many papers are checked per click, as the server takes them. */
export const CHECK_AT_ONCE = 20;

/** What a closer look changed, in a sentence for the reader. */
export function checkResult(before: ReviewPaper[], after: ReviewPaper[]): string {
  const old = new Map(before.map((p) => [p.id, p]));
  const checked = after.filter((p) => p.checked && !old.get(p.id)?.checked);
  if (!checked.length) return "No paper could be checked. Try again in a moment.";
  const names = { relevant: "Relevant", related: "Related", out: "Screened out" };
  const moves = (["relevant", "related", "out"] as const)
    .map((band) => ({
      band,
      count: checked.filter((p) => bandOf(p) === band && bandOf(old.get(p.id)!) !== band).length,
    }))
    .filter(({ count }) => count)
    .map(({ band, count }) => `${count} moved to ${names[band]}`);
  return `Checked ${checked.length} paper${checked.length === 1 ? "" : "s"}. ${moves.length ? `${moves.join(", ")}.` : "None changed list."}`;
}

export interface PaperGroup {
  /** Empty for the one group of an ungrouped list. */
  name: string;
  summary: string;
  papers: ReviewPaper[];
}

/** The papers in the groups to show, in order. The papers arrive best first and stay so, except
 * that ungrouped ones with only a first rating come after the rest. */
export function grouped(papers: ReviewPaper[], by: Grouping, themes: Review["themes"]): PaperGroup[] {
  if (by === "theme" && themes.length) {
    const groups: PaperGroup[] = themes.map((theme) => ({
      ...theme,
      papers: papers.filter((p) => p.theme === theme.name),
    }));
    const named = new Set(themes.map((t) => t.name));
    const rest = papers.filter((p) => !named.has(p.theme));
    if (rest.length) groups.push({ name: "Not in a theme", summary: "", papers: rest });
    return groups.filter((group) => group.papers.length);
  }
  if (by === "year") {
    const years = [...new Set(papers.map((p) => p.year))].sort((a, b) => (b ?? 0) - (a ?? 0));
    return years.map((year) => ({
      name: year ? String(year) : "No year",
      summary: "",
      papers: papers.filter((p) => p.year === year),
    }));
  }
  const [checked, first] = [papers.filter((p) => p.checked), papers.filter((p) => !p.checked)];
  return [
    { name: "", summary: "", papers: checked },
    {
      name: "First rating only",
      summary: "Rated once, by a smaller and faster model. Treat these ratings as rougher than the ones above.",
      papers: first,
    },
  ].filter((group) => group.papers.length);
}

/** "2019 to 2024", "since 2019", "up to 2024" or "any year". */
export function yearRange(from: number | null, to: number | null): string {
  if (from && to) return from === to ? String(from) : `${from} to ${to}`;
  if (from) return `since ${from}`;
  if (to) return `up to ${to}`;
  return "any year";
}

/** A typed year, or null when the box is empty or not a year. */
export function parseYear(text: string): number | null {
  const year = Number(text.trim());
  return /^\d{4}$/.test(text.trim()) && year >= 1800 && year <= 2100 ? year : null;
}

/** One entry per non-empty line. */
export const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
