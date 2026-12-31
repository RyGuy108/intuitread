/** The citations of a notebook and its reference list, written in the reader's style. */
import type { JSONContent } from "@tiptap/core";

import { citeKey, pageLocator, withUniqueKeys, type CitablePaper, type Locator } from "./citation";
import type { Formatter, ListEntry } from "./citation-engine";
import { findStyle } from "./cite-styles";
import { shortAuthors } from "./format";
import { eachNode, type CitationAttrs, type Work } from "./notebook-schema";

/** A paper of the library or an outside source, as it is cited. */
export type CitedWork = CitablePaper & { id: string; created_at: string; page_count?: number };
export type Works = ReadonlyMap<string, CitedWork>;

type Cited = Pick<CitationAttrs, "paperId" | "sourceId" | "work"> & Partial<CitationAttrs>;

/** Tells the works of a notebook apart: papers and outside sources have ids of their own. */
export const workKey = ({ paperId, sourceId }: { paperId?: string | null; sourceId?: string | null }): string =>
  paperId ? `paper:${paperId}` : `source:${sourceId ?? ""}`;

/** What is known of a work now, or else what was kept with the citation. */
export function workFor(cited: Cited, works: Works): CitedWork | null {
  const key = workKey(cited);
  const kept: Work | null | undefined = cited.work;
  return works.get(key) ?? (kept ? { ...kept, id: key, created_at: "" } : null);
}

/** The page a citation names, as printed. "Figure 3" stands for its page. */
export function locatorOf(cite: Cited, work: CitedWork): Locator | null {
  if (!cite.page || cite.showPage === false || cite.object) return null;
  return pageLocator([cite.page, cite.pageEnd ?? cite.page], { pageRange: work.page_range, pageCount: work.page_count ?? 0 });
}

export interface PageChoice {
  page: number;
  pageEnd: number | null;
  /** The number printed on the page, where it is not the page's place in the PDF. */
  printed: string | null;
}

/** One page of a work, or the pages from one to another. Null where it has none such. */
export function pageChoice(work: CitedWork, page: number, pageEnd: number | null = null): PageChoice | null {
  const last = work.page_count || Infinity;
  if (page < 1 || page > last || (pageEnd !== null && (pageEnd <= page || pageEnd > last))) return null;
  const { value } = pageLocator([page, pageEnd ?? page], { pageRange: work.page_range, pageCount: work.page_count ?? 0 });
  return { page, pageEnd, printed: value === (pageEnd ? `${page}-${pageEnd}` : `${page}`) ? null : value };
}

/** The pages that were typed: "3", "p. 3" or "3-5", by their place in the PDF or by what is printed on them. */
export function typedPages(query: string, work: CitedWork): PageChoice[] {
  const typed = /^(?:pages?|pp?\.?)?\s*(\d{1,6})(?:\s*[-–]\s*(\d{1,6}))?$/i.exec(query.trim());
  if (!typed) return [];
  const [from, to] = [Number(typed[1]), typed[2] ? Number(typed[2]) : null];
  const first = pageChoice(work, 1)?.printed;
  // How far the printed numbers run ahead of the places in the PDF.
  const ahead = first && /^\d+$/.test(first) ? Number(first) - 1 : 0;
  return [pageChoice(work, from, to), ahead ? pageChoice(work, from - ahead, to && to - ahead) : null].filter((each) => each !== null);
}

/** Two citations with the same signature read the same. */
export const signature = (cited: Cited): string =>
  JSON.stringify([workKey(cited), cited.showPage === false ? null : cited.page, cited.pageEnd, cited.object, !!cited.narrative]);

/** Every citation in a document, also those of its passages and figures, in reading order. */
export function citationsIn(doc: JSONContent): Cited[] {
  const found: Cited[] = [];
  for (const { type, attrs } of eachNode(doc)) {
    if (!attrs) continue;
    if (type === "citation" || type === "passage") found.push(attrs as unknown as Cited);
    else if (type === "figure") found.push({ paperId: attrs.paperId, sourceId: null, work: attrs.work, page: attrs.page, object: null });
  }
  return found;
}

/** Whether the reference list would change: what the citations are, not where they stand. */
export const citedSignature = (doc: JSONContent): string => citationsIn(doc).map(signature).join("\n");

export interface Reference extends ListEntry<CitedWork> {
  key: string;
}

export interface FormattedCitations {
  /** The HTML of a citation, by its signature. */
  inText: ReadonlyMap<string, string>;
  references: Reference[];
}

export const NO_CITATIONS: FormattedCitations = { inText: new Map(), references: [] };

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatCitations(cites: Cited[], works: Works, format: Formatter, style: string): FormattedCitations {
  // In the order they are first cited, which is how numbered styles count.
  const order = new Map<string, CitedWork>();
  for (const cite of cites) {
    const work = workFor(cite, works);
    if (work && !order.has(workKey(cite))) order.set(workKey(cite), work);
  }
  const keyed = withUniqueKeys([...order.values()]);
  const byKey = new Map([...order.keys()].map((key, index) => [key, keyed[index]]));
  const known = cites.filter((cite) => byKey.has(workKey(cite)));
  const items = known.map((cite) => {
    const work = byKey.get(workKey(cite))!;
    return {
      key: citeKey(work),
      locator: locatorOf(cite, work),
      suffix: cite.object ? `, ${cite.object}` : undefined,
      noAuthor: !!cite.narrative,
    };
  });
  const numeric = findStyle(style).numeric;
  let written = format.inTexts(keyed, items, style);
  // A style that cites in footnotes writes out the whole reference, which can't stand in a line.
  if (!numeric && written.some((html) => !/^[([<]/.test(html) || html.length > 160)) written = format.inTexts(keyed, items, "apa");
  const inText = new Map<string, string>();
  known.forEach((cite, index) => {
    const id = signature(cite);
    if (inText.has(id)) return;
    const work = byKey.get(workKey(cite))!;
    const name = work.authors.length ? shortAuthors(work.authors) : work.title;
    const raised = written[index].startsWith("<sup>");
    inText.set(id, cite.narrative ? `${escape(name)}${raised ? "" : " "}${written[index]}` : written[index]);
  });
  const keys = new Map(keyed.map((work, index) => [work, [...order.keys()][index]]));
  return { inText, references: format.list(keyed, style).map((entry) => ({ ...entry, key: keys.get(entry.paper)! })) };
}

export const textOf = (html: string): string =>
  html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&");
