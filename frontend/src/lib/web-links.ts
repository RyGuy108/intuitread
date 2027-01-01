import type { LinkedPaper, PaperSummary, WebLink } from "./api";

/** "distill.pub/2016/augmented-rnns": an address as people read it. */
export function shortAddress(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    let path = pathname.replace(/\/$/, "");
    try {
      path = decodeURIComponent(path);
    } catch {
      // Not UTF-8: shown as it is.
    }
    return host.replace(/^www\./, "") + path;
  } catch {
    return url;
  }
}

/** The site's own name, or else its address without the page. */
export const siteName = (link: Pick<WebLink, "site" | "url">) => link.site ?? shortAddress(link.url).split("/")[0];

/** Its title, or its address until the page has been read. */
export const linkTitle = (link: Pick<WebLink, "title" | "url">) => link.title ?? shortAddress(link.url);

/** Whether a website has every word: in its title, address, notes or the papers it links to. */
export function matchesWebLink(link: WebLink, query: string): boolean {
  const papers = link.papers.map((paper) => paper.label).join(" ");
  const haystack = [link.title, link.url, link.site, link.description, link.note, papers].join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

/** The library's copy of a paper that a website links to. */
export function ownedPaper(linked: LinkedPaper, papers: PaperSummary[]): PaperSummary | undefined {
  return papers.find(
    (paper) =>
      (linked.arxiv_id && paper.arxiv_id?.replace(/v\d+$/, "") === linked.arxiv_id) ||
      (linked.doi && paper.doi?.toLowerCase() === linked.doi) ||
      paper.source_url === linked.link,
  );
}
