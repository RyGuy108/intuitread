/** What to tell the reader when a search service did not do its part in a review or map. */

export const SOURCE_NAMES: Record<string, string> = {
  semantic_scholar: "Semantic Scholar",
  openalex: "OpenAlex",
  arxiv: "arXiv",
  library: "your library",
};

export const listNames = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export interface SearchGap {
  /** Which services failed, and how far. */
  what: string;
  /** How much that matters for the papers shown. */
  effect: string;
  /** What to do about it, from the services that said why. */
  fixes: string[];
}

/** Null when every service answered. OpenAlex has most of the literature and the citation links, so
 * going without it is worse than going without the others. */
export function searchGap(
  answered: string[],
  failed: string[],
  problems: Record<string, string>,
  kind: "review" | "map",
): SearchGap | null {
  if (!failed.length) return null;
  const names = (services: string[]) => listNames(services.map((s) => SOURCE_NAMES[s] ?? s));
  const silent = failed.filter((s) => !answered.includes(s));
  const partly = failed.filter((s) => answered.includes(s));
  const what = [
    silent.length ? `${names(silent)} did not answer any of the searches.` : "",
    partly.length ? `${names(partly)} answered only some of the searches.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const effect = silent.includes("openalex")
    ? `Most papers are found through OpenAlex, so this ${kind} is probably missing important ones.`
    : `This ${kind} may be missing papers.`;
  const fixes = failed.flatMap((s) => problems[s] ?? []);
  return { what, effect, fixes: fixes.length ? fixes : ["Searching again later may find more."] };
}
