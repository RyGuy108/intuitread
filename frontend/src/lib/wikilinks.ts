// Obsidian-style [[links]]: [[Paper title]], [[Paper title|label]] or [[paper:<id>|label]]. Any of
// them can name a page: [[Paper title#3|(Vaswani et al., 2017, p. 3)]].
const WIKILINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

/** The page at the end of what a link names. */
const PAGE = /#(\d+)\s*$/;

export const WIKI_SCHEME = "wiki:";

function titleKey(title: string): string {
  return title.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

export function resolveWikiTarget(
  target: string,
  papers: ReadonlyArray<{ id: string; title: string }>,
): string | null {
  const trimmed = target.trim();
  if (trimmed.startsWith("paper:")) {
    const id = trimmed.slice("paper:".length).split("#")[0].trim();
    return papers.some((paper) => paper.id === id) ? id : null;
  }
  const titled = (title: string) => papers.find((paper) => titleKey(paper.title) === titleKey(title))?.id;
  return titled(trimmed) ?? titled(trimmed.replace(PAGE, "")) ?? null;
}

/** The page that a link opens its paper at. */
export function wikiPage(target: string): number | null {
  const page = PAGE.exec(target);
  return page ? Number(page[1]) : null;
}

/** A citation in a note: it reads as the citation and opens the paper at its page. The paper goes
 * by its title, which reads better in the note, unless a link can't hold that title. */
export function wikiCitation(paper: { id: string; title: string }, page: number | null, citation: string): string {
  const title = paper.title.replace(/\s+/g, " ").trim();
  const target = /[[\]|#]/.test(title) || title.startsWith("paper:") ? `paper:${paper.id}` : title;
  return `[[${target}${page ? `#${page}` : ""}|${citation.replace(/[[\]|\n]+/g, " ").trim()}]]`;
}

/** Rewrite [[links]] into Markdown links with a wiki: href so the renderer can resolve them. */
export function wikilinksToMarkdown(text: string): string {
  return text.replace(WIKILINK, (match, target: string, label: string | undefined) => {
    const cleanTarget = target.trim();
    if (!cleanTarget) return match;
    const shown = (label ?? cleanTarget).trim().replace(/[[\]]/g, "");
    return `[${shown}](${WIKI_SCHEME}${encodeURIComponent(cleanTarget)})`;
  });
}

/** The partial [[query the user is typing at the caret, if any. */
export function openWikiQuery(text: string, caret: number): string | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("[[");
  if (start === -1) return null;
  const query = before.slice(start + 2);
  if (query.includes("]]") || query.includes("\n") || query.includes("|")) return null;
  return query;
}
