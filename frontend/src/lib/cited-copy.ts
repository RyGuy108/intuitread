/** Things of a paper copied into another app together with where they are from. */
import { pageLocator, workAddress, type CitablePaper, type Locator, type PageNumbering } from "./citation";
import { loadFormatter, type Formatter } from "./citation-engine";
import { findStyle } from "./cite-styles";
import { captionOf, escapeHtml, quoted, type Copied } from "./copy";

export type CopiedPaper = CitablePaper & { page_count?: number };

/** By itself, "[1]" says nothing about which work is meant, so numbered styles give way to APA. */
export const wordedStyle = (style: string): string => (findStyle(style).numeric ? "apa" : style);

export const pageOf = (paper: CopiedPaper, page: number, labels: PageNumbering["labels"] = null): Locator =>
  pageLocator([page], { labels, pageRange: paper.page_range, pageCount: paper.page_count ?? 0 });

/** "(Wang et al., 2023, p. 4)", linked to the paper itself. */
function citation(format: Formatter, paper: CopiedPaper, style: string, locator: Locator): Copied & { html: string } {
  const text = format.inText(paper, wordedStyle(style), locator);
  const address = workAddress(paper);
  return { text, html: address ? `<a href="${escapeHtml(address)}">${escapeHtml(text)}</a>` : escapeHtml(text) };
}

const formatter = (style: string) => loadFormatter(wordedStyle(style));

export function citedQuote(format: Formatter, paper: CopiedPaper, style: string, quote: string, locator: Locator): Copied {
  const cite = citation(format, paper, style, locator);
  return { text: `${quoted(quote)} ${cite.text}`, html: `<p>${escapeHtml(quoted(quote))} ${cite.html}</p>` };
}

/** A highlight or margin note. The paper's words are in quotation marks, and the reader's own are named. */
export async function citedNote(paper: CopiedPaper, style: string, note: { quote: string; text: string; page: Locator }): Promise<Copied> {
  const format = await formatter(style);
  const own = note.text.trim();
  if (!note.quote) {
    const cite = citation(format, paper, style, note.page);
    return { text: `My note: ${own} ${cite.text}`, html: `<p>My note: ${lines(own)} ${cite.html}</p>` };
  }
  const quote = citedQuote(format, paper, style, note.quote, note.page);
  return own ? { text: `${quote.text}\n\nMy note: ${own}`, html: `${quote.html}<p>My note: ${lines(own)}</p>` } : quote;
}

const lines = (text: string) => escapeHtml(text).replace(/\n/g, "<br>");

export async function citedFigure(paper: CopiedPaper, style: string, figure: { label: string; caption: string; page: Locator; src: string; width: number }): Promise<Copied> {
  const cite = citation(await formatter(style), paper, style, figure.page);
  const caption = captionOf(figure) || `Page ${figure.page.value}`;
  return {
    text: `${caption} ${cite.text}`,
    html: `<p><img src="${figure.src}" width="${Math.min(600, Math.round(figure.width * 1.35))}"></p><p><i>${escapeHtml(caption)}</i> ${cite.html}</p>`,
  };
}
