import { entryType, type CitablePaper } from "./citation";

/** A spreadsheet runs a cell that starts with = + - or @ as a formula; a quote stops it. */
function cell(value: string | number | null | undefined): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The details of each paper as a table, one row each, for a spreadsheet. */
export function referencesCsv(papers: CitablePaper[]): string {
  const rows = papers.map((paper) => [
    paper.cite_key,
    paper.title,
    paper.authors.map((name) => name.replace(/^\{(.*)\}$/, "$1")).join("; "),
    paper.year,
    paper.venue,
    paper.volume,
    paper.issue,
    paper.page_range,
    paper.publisher,
    entryType(paper),
    paper.doi,
    paper.arxiv_id,
    paper.doi ? `https://doi.org/${paper.doi}` : (paper.published_url ?? (paper.arxiv_id ? `https://arxiv.org/abs/${paper.arxiv_id}` : paper.source_url)),
  ]);
  const head = ["Key", "Title", "Authors", "Year", "Journal or proceedings", "Volume", "Issue", "Pages", "Publisher", "Type", "DOI", "arXiv ID", "Link"];
  // The mark at the start makes Excel read accents rightly.
  return `\uFEFF${[head, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** The ids of the papers that an answer names or cites, in the order it does. */
export function papersInAnswer(content: string, quotes: ReadonlyArray<{ paper_id: string }>): string[] {
  const ids = [...content.matchAll(/\]\((?:cite:(\d+)|paper:([^)\s]+))\)/g)].map(([, quote, paper]) => (paper ? paper : quotes[Number(quote)]?.paper_id));
  return [...new Set([...ids, ...quotes.map((quote) => quote.paper_id)].filter((id): id is string => !!id))];
}
