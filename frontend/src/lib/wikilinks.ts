// Obsidian-style [[links]]: [[Paper title]], [[Paper title|label]] or [[paper:<id>|label]].
const WIKILINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

export const WIKI_SCHEME = "wiki:";

export function titleKey(title: string): string {
  return title.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

export function resolveWikiTarget(
  target: string,
  papers: ReadonlyArray<{ id: string; title: string }>,
): string | null {
  const trimmed = target.trim();
  if (trimmed.startsWith("paper:")) {
    const id = trimmed.slice("paper:".length).trim();
    return papers.some((paper) => paper.id === id) ? id : null;
  }
  const key = titleKey(trimmed);
  return papers.find((paper) => titleKey(paper.title) === key)?.id ?? null;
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
