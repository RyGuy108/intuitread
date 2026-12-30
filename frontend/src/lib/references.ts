import type { PDFDocumentProxy } from "pdfjs-dist";

import type { Rect } from "./api";
import type { PaperObject } from "./objects";
import type { PageSize } from "./pdf";
import { toRawItems, type RawItem } from "./structure";

/**
 * In-line citations: where a click on "[12]" or "(Vaswani et al., 2017)" should go.
 *
 * Most PDFs made with LaTeX carry the answer themselves, as link annotations that point at the
 * entry in the reference list. For PDFs that have none (many publisher and older files), the
 * reference list is read from the text and each citation in the body is matched to its entry.
 */

/** A run of a line's text and where it sits, so a few characters of the line can be located. */
interface Span {
  /** Offset of the run in the line's text. */
  start: number;
  length: number;
  left: number;
  width: number;
}

/** A line of text on a page, in PDF units measured from the top-left corner. */
export interface TextLine {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
  spans?: Span[];
}

/** A box on a page, in PDF units measured from the top-left corner. */
export interface PageBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A clickable region on a page. */
export interface PageLink {
  /** Where it is, as fractions of the page. */
  rect: Rect;
  /** A web address, for links that leave the paper. */
  url?: string;
  /** A destination inside the PDF, as pdf.js gives it. */
  dest?: string | unknown[];
  /** An entry of the reference list read from the text (index into the list). */
  entry?: number;
  /** The figure, table or equation it names. */
  object?: PaperObject;
  /** Whether it is known to be a citation (as opposed to a link to a figure or section). */
  citation: boolean;
}

/** A place in the paper: a page and a point on it (PDF units from the top-left). */
export interface Place {
  page: number;
  left: number;
  top: number;
}

export interface RefEntry extends Place {
  text: string;
  /** Around its lines (those on the page and in the column where it starts). */
  box: PageBox;
  /** Its number in a numbered list. */
  number?: number;
  /** Its label in a list keyed by letters, such as "Vas17" or "B-Em". */
  label?: string;
  /** The first author's surname, lower-cased, for author-year citations. */
  surname?: string;
  years: string[];
}

const HEADING = /^(?:\d+\.?\s+|[IVX]+\.\s+)?(references?(?: and notes| cited)?|bibliography|literature cited|works cited)\s*$/i;
const NUMBERED = /^\s*(?:\[(\d{1,3})\]|(\d{1,3})\.)\s+\S/;
const LABELLED = /^\s*\[([\p{L}][^\]\s]{0,11})\]\s+\S/u;
/** A heading that ends a reference list, when more of the paper follows it. */
const AFTER_LIST =
  /^(?:[A-Z\d]{1,3}\.?\s+)?(appendi(?:x|ces)|supplement(?:ary|al)?(?: material| information)?|acknowledge?ments?|author contributions?|checklist)\b/i;
const YEAR = /\b(1[89]\d{2}|20\d{2})[a-z]?\b/g;
const INITIALS = /^(?:[A-Z]\.?-?){1,3}$/;
const MAX_ENTRY_LINES = 14;

const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** The first author's surname of a reference entry, whichever way round the names are written. */
export function firstSurname(entry: string): string | undefined {
  const text = entry
    .replace(NUMBERED, (match) => match.slice(-1))
    .replace(LABELLED, (match) => match.slice(-1))
    .trim();
  let first = text.split(/,|\s+and\s+|\s+&\s+|;/)[0] ?? "";
  // "John Smith. A title" has no comma to end the name at; "L. M. Adleman" must not end at "M.".
  for (const stop of first.matchAll(/\.\s+(?=\p{Lu}\p{Ll}{3,})/gu)) {
    if (/\p{Lu}\p{Ll}+/u.test(first.slice(0, stop.index))) {
      first = first.slice(0, stop.index);
      break;
    }
  }
  const words = first.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  while (words.length > 1 && INITIALS.test(words[words.length - 1])) words.pop();
  const surname = words.at(-1)?.replace(/[^\p{L}'’-]/gu, "");
  return surname && surname.length >= 2 && /^\p{Lu}/u.test(surname) ? fold(surname) : undefined;
}

/** Join the lines of one entry, closing up words broken across lines. */
function joinLines(lines: TextLine[]): string {
  let text = "";
  for (const line of lines) {
    if (!text) text = line.text;
    else if (/[a-z]-$/.test(text) && /^[a-z]/.test(line.text)) text = text.slice(0, -1) + line.text;
    else text += ` ${line.text}`;
  }
  return text.trim();
}

function around(lines: TextLine[]): PageBox {
  return {
    left: Math.min(...lines.map((line) => line.left)),
    top: Math.min(...lines.map((line) => line.top)),
    right: Math.max(...lines.map((line) => line.right)),
    bottom: Math.max(...lines.map((line) => line.bottom)),
  };
}

type ListLine = TextLine & { page: number; column: number };

function toEntry(lines: ListLine[], key?: number | string): RefEntry {
  const text = joinLines(lines);
  const head = lines[0];
  const first = lines.filter((line) => line.page === head.page && line.column === head.column && line.top >= head.top - 1);
  return {
    page: head.page,
    left: head.left,
    top: head.top,
    text,
    box: around(first),
    number: typeof key === "number" ? key : undefined,
    label: typeof key === "string" ? key : undefined,
    surname: firstSurname(text),
    years: [...new Set(Array.from(text.matchAll(YEAR), (match) => match[1]))],
  };
}

export interface ReferenceList {
  entries: RefEntry[];
  /** Where the list starts (the line after its heading): page number and index into its lines. */
  start: { page: number; index: number } | null;
}

/**
 * Lines printed on most pages at the same height (journal names, "Published as a conference
 * paper at…", page numbers) are not part of the text and must not end up inside a reference.
 */
function runningHeads(pages: TextLine[][]): Set<string> {
  const seen = new Map<string, number>();
  const keyOf = (line: TextLine) => `${Math.round(line.top / 3)}:${line.text.replace(/\d+/g, "#")}`;
  for (const lines of pages) {
    for (const key of new Set(lines.filter((line) => line.text.length < 120).map(keyOf))) {
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  const needed = Math.max(3, Math.ceil(pages.length * 0.4));
  return new Set([...seen].filter(([, count]) => count >= needed).map(([key]) => key));
}

const headKey = (line: TextLine) => `${Math.round(line.top / 3)}:${line.text.replace(/\d+/g, "#")}`;

/**
 * Read the reference list: everything after the last "References" heading, split into entries.
 * A numbered list is split at "[12]" or "12.", a lettered one at "[Vas17]"; an author-year list
 * at the hanging indent, or at the gaps between entries when there is no indent. The list ends
 * at an appendix. `pages[i]` holds page i+1's lines in reading order.
 */
export function parseReferences(pages: TextLine[][], pageWidths: number[]): ReferenceList {
  let start: { page: number; index: number } | null = null;
  pages.forEach((lines, page) =>
    lines.forEach((line, index) => {
      if (line.text.length < 40 && HEADING.test(line.text)) start = { page, index };
    }),
  );
  if (!start) {
    // Some journals (Physical Review Letters, Science) print the list with no heading. It is
    // then the last place where a line opening with "[1]" is soon followed by one with "[2]".
    for (let page = pages.length - 1; page >= 0 && !start; page -= 1) {
      for (let index = pages[page].length - 1; index >= 0; index -= 1) {
        const number = NUMBERED.exec(pages[page][index].text);
        if (!number || Number(number[1] ?? number[2]) !== 1) continue;
        const after = [...pages[page].slice(index + 1), ...(pages[page + 1] ?? [])].slice(0, 12);
        if (after.some((line) => Number(NUMBERED.exec(line.text)?.slice(1).find(Boolean)) === 2)) {
          start = { page, index: index - 1 };
          break;
        }
      }
    }
  }
  if (!start) return { entries: [], start: null };
  const from = start as { page: number; index: number };
  const heads = runningHeads(pages);
  const lines: ListLine[] = [];
  let ended = false;
  for (let page = from.page; page < pages.length && !ended; page += 1) {
    const width = pageWidths[page] ?? 612;
    for (let index = page === from.page ? from.index + 1 : 0; index < pages[page].length; index += 1) {
      const line = pages[page][index];
      if (/^\d{1,4}$/.test(line.text) || heads.has(headKey(line))) continue; // page numbers, running heads
      if (lines.length > 2 && line.text.length < 60 && AFTER_LIST.test(line.text)) {
        ended = true;
        break;
      }
      lines.push({ ...line, page: page + 1, column: line.left > width * 0.47 ? 1 : 0 });
    }
  }
  const where = { page: from.page + 1, index: from.index + 1 };
  if (lines.length < 2) return { entries: [], start: where };

  const moved = (line: ListLine, prev: ListLine) =>
    line.page !== prev.page || line.column !== prev.column || line.top < prev.top - 2;
  // Text set apart from the entry above it (a wide gap, in the same column) is no longer the list.
  const apart = (line: ListLine, prev: ListLine) => !moved(line, prev) && line.top - prev.bottom > line.height * 1.6;

  const entries: RefEntry[] = [];
  const numbered = NUMBERED.test(lines[0].text);
  const labelled = !numbered && LABELLED.test(lines[0].text);
  if (numbered || labelled) {
    let current: ListLine[] = [];
    let key: number | string = 0;
    let open = true;
    for (const line of lines) {
      const prev = current[current.length - 1];
      let found: number | string | null = null;
      if (numbered) {
        const match = NUMBERED.exec(line.text);
        const value = match ? Number(match[1] ?? match[2]) : null;
        // Only the next number starts an entry: "2017. Proceedings of…" must not.
        if (value !== null && (value === Number(key) + 1 || (key === 0 && value <= 1))) found = value;
      } else {
        found = LABELLED.exec(line.text)?.[1] ?? null;
      }
      if (found !== null) {
        if (current.length) entries.push(toEntry(current, key));
        current = [line];
        key = found;
        open = true;
      } else if (open && prev && current.length < MAX_ENTRY_LINES && !apart(line, prev)) current.push(line);
      else open = false;
    }
    if (current.length) entries.push(toEntry(current, key));
    return { entries, start: where };
  }

  // Author-year list. Entries start at the column's left edge and continue indented, if the
  // list is set with a hanging indent; otherwise a wider gap separates one entry from the next.
  const edge = new Map<string, number>();
  for (const line of lines) {
    const key = `${line.page}:${line.column}`;
    edge.set(key, Math.min(edge.get(key) ?? Infinity, line.left));
  }
  const indentOf = (line: ListLine) => line.left - (edge.get(`${line.page}:${line.column}`) ?? line.left);
  const hanging = lines.filter((line) => indentOf(line) > 4).length >= lines.length * 0.25;
  const gaps = lines
    .slice(1)
    .map((line, index) => line.top - lines[index].bottom)
    .filter((gap) => gap > -2 && gap < 40)
    .sort((a, b) => a - b);
  const usualGap = gaps[Math.floor(gaps.length * 0.3)] ?? 0;
  // Evenly spaced lines give no gap to go by; an entry then starts after a line that ends one.
  const even = (gaps[gaps.length - 1] ?? 0) - usualGap < lines[0].height * 0.3;
  let current: ListLine[] = [];
  lines.forEach((line, index) => {
    const prev = lines[index - 1];
    let starts = !prev;
    if (prev) {
      if (hanging) starts = indentOf(line) <= 2;
      else if (even || moved(line, prev)) starts = /[.\])]$/.test(prev.text) && /^\p{Lu}/u.test(line.text);
      else starts = line.top - prev.bottom > usualGap + line.height * 0.3;
    }
    if (starts && current.length) {
      entries.push(toEntry(current));
      current = [];
    }
    if (current.length < MAX_ENTRY_LINES) current.push(line);
  });
  if (current.length) entries.push(toEntry(current));
  // What is left of the page after the list (a footnote, a stray caption) names no author and year.
  return { entries: entries.filter((entry) => entry.text.length >= 20 && entry.surname && entry.years.length), start: where };
}

export interface Marker {
  start: number;
  end: number;
  entry: number;
}

const BRACKETS = /\[([^\][]{1,80})\]/g;
const AUTHOR_YEAR =
  /(\p{Lu}[\p{L}'’-]+)(?:\s+et\s+al\.?,?|,?\s+(?:and|&)\s+\p{Lu}[\p{L}'’-]+)?(?:’s|'s)?\s*,?\s*[[(]?\s*((?:1[89]|20)\d{2})[a-z]?/gu;

/**
 * Find the citations in a stretch of body text and say which entry each one points at.
 * Numbered lists are cited as [3], [3, 7] or [3–5]; lettered ones as [Vas17] or [B-Em, K];
 * other lists as "Kingma and Ba (2014)" or "(Kingma & Ba, 2014)". A marker that matches no
 * entry is not a citation and is left out.
 */
export function findMarkers(text: string, entries: RefEntry[]): Marker[] {
  const markers: Marker[] = [];
  const keyed = new Map<string, number>();
  entries.forEach((entry, index) => {
    const key = entry.number !== undefined ? String(entry.number) : entry.label;
    if (key !== undefined && !keyed.has(key)) keyed.set(key, index);
  });
  if (keyed.size) {
    const numbered = entries.some((entry) => entry.number !== undefined);
    for (const match of text.matchAll(BRACKETS)) {
      const inner = match[1];
      // "[3, 7]" and "[3–5]" hold numbers only; anything else in brackets is not a citation.
      if (numbered && !/^\s*\d{1,3}(?:\s*[-–,;]\s*\d{1,3})*\s*$/.test(inner)) continue;
      const parts = numbered ? inner.matchAll(/\d{1,3}/g) : inner.matchAll(/[^,;]+/g);
      for (const part of parts) {
        const key = part[0].trim();
        const entry = keyed.get(key);
        if (entry === undefined) continue;
        const start = match.index + 1 + part.index + (part[0].length - part[0].trimStart().length);
        markers.push({ start, end: start + key.length, entry });
      }
    }
    return markers;
  }
  for (const match of text.matchAll(AUTHOR_YEAR)) {
    const surname = fold(match[1]);
    const candidates = entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.surname === surname && entry.years.includes(match[2]));
    if (!candidates.length) continue;
    // Two papers by the same first author in one year: prefer the one whose text has the rest
    // of the citation (the second author's name).
    const words = fold(match[0])
      .split(/[^\p{L}]+/u)
      .filter((word) => word.length > 2 && word !== surname && word !== "and");
    const best = candidates.find(({ entry }) => words.every((word) => fold(entry.text).includes(word))) ?? candidates[0];
    markers.push({ start: match.index, end: match.index + match[0].length, entry: best.index });
  }
  return markers;
}

/**
 * The left edge that entries hang from in the column around a place, or null when the list there
 * is not set with a hanging indent. A page can hold body text above the list, so only the lines
 * from a little above the place on are looked at.
 */
function hangingEdge(lines: TextLine[], place: Place): number | null {
  const column = lines.filter((line) => line.text.length > 3 && line.bottom > place.top - line.height * 6);
  if (column.length < 3) return null;
  const edge = Math.min(...column.map((line) => line.left));
  const back = column.filter((line) => line.left <= edge + 2).length;
  const indented = column.filter((line) => line.left > edge + 4 && line.left < edge + 40).length;
  return back >= 2 && indented >= 2 && back + indented >= column.length * 0.8 ? edge : null;
}

/**
 * The reference entry at a point on a page (where a citation link lands): its first line and
 * the lines that continue it, up to the next entry.
 */
export function entryAt(lines: TextLine[], place: Place, pageWidth: number): { text: string; box: PageBox } | null {
  const sameColumn = (line: TextLine) => line.left > pageWidth * 0.47 === place.left > pageWidth * 0.47 - 12;
  // Some PDFs put the link's target a line above the entry, some on its first line. A line
  // that opens with the entry's number or label settles it; otherwise take the line there.
  const near = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => sameColumn(line) && line.text.length > 3 && line.bottom > place.top - line.height * 0.4 && line.top < place.top + line.height * 2.6);
  const opener = near.find(({ line }) => NUMBERED.test(line.text) || LABELLED.test(line.text));
  // With a hanging indent, an entry can only open at the edge: an indented line there is the
  // tail of the entry above.
  const edge = opener ? null : hangingEdge(lines.filter(sameColumn), place);
  const opens = (line: TextLine) => edge === null || line.left <= edge + 2;
  const first = (opener ?? near.find(({ line }) => line.bottom > place.top + 1 && opens(line)))?.index ?? -1;
  if (first === -1) return null;
  const head = lines[first];
  const picked = [head];
  for (let index = first + 1; index < lines.length && picked.length < MAX_ENTRY_LINES; index += 1) {
    const line = lines[index];
    const prev = picked[picked.length - 1];
    if (line.top < prev.top - 2 || !sameColumn(line)) break;
    if (line.top - prev.bottom > Math.max(prev.height * 0.55, 4)) break;
    if (NUMBERED.test(line.text) || LABELLED.test(line.text)) break;
    if (edge !== null && opens(line)) break;
    // A hanging indent that comes back to the edge marks the next entry.
    if (picked.length > 1 && picked[1].left > head.left + 3 && line.left <= head.left + 1.5) break;
    picked.push(line);
  }
  const text = joinLines(picked);
  return text ? { text, box: around(picked) } : null;
}

/** Whether a stretch of text reads as an entry of a reference list. */
export function looksLikeReference(text: string): boolean {
  return text.length >= 30 && new RegExp(YEAR.source).test(text) && /[.,]/.test(text);
}

/** Turn a pdf.js destination into a page and a point on it. */
async function resolveDest(pdf: PDFDocumentProxy, dest: string | unknown[], sizes: PageSize[]): Promise<Place | null> {
  try {
    const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const target = explicit[0];
    const index =
      typeof target === "number" ? target : await pdf.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
    const size = sizes[index];
    if (!size) return null;
    const kind = (explicit[1] as { name?: string } | undefined)?.name;
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    let left: number | null = null;
    let fromBottom: number | null = null;
    if (kind === "XYZ") [left, fromBottom] = [number(explicit[2]), number(explicit[3])];
    else if (kind === "FitH" || kind === "FitBH") fromBottom = number(explicit[2]);
    else if (kind === "FitR") [left, fromBottom] = [number(explicit[2]), number(explicit[5])];
    const top = fromBottom === null ? 0 : Math.min(size.height, Math.max(0, size.height - fromBottom));
    return { page: index + 1, left: left ?? 0, top };
  } catch {
    return null; // a broken link
  }
}

/** Group a page's text into lines, keeping where each run of a line sits. */
export function toLines(items: RawItem[]): TextLine[] {
  const lines: Array<TextLine & { spans: Span[] }> = [];
  let line: (TextLine & { spans: Span[] }) | null = null;
  for (const item of items) {
    let str = item.str.replace(/\s+/g, " ");
    const right = item.left + item.width;
    const bottom = item.top + item.height;
    if (line) {
      const shared = Math.min(line.bottom, bottom) - Math.max(line.top, item.top);
      const sameRow = shared > Math.min(line.height, item.height) * 0.4;
      const continues = item.left >= line.left - 2 && item.left <= line.right + line.height * 3;
      if (sameRow && continues) {
        const gap = item.left - line.right;
        if (line.text.endsWith(" ")) str = str.trimStart();
        else if (gap > item.height * 0.12 && !str.startsWith(" ")) line.text += " ";
        line.spans.push({ start: line.text.length, length: str.length, left: item.left, width: item.width });
        line.text += str;
        line.right = Math.max(line.right, right);
        line.top = Math.min(line.top, item.top);
        line.bottom = Math.max(line.bottom, bottom);
        line.height = Math.max(line.height, item.height);
        continue;
      }
    }
    str = str.trimStart();
    line = {
      text: str,
      left: item.left,
      right,
      top: item.top,
      bottom,
      height: item.height,
      spans: [{ start: 0, length: str.length, left: item.left, width: item.width }],
    };
    lines.push(line);
  }
  for (const each of lines) each.text = each.text.trimEnd();
  return lines.filter((each) => each.text);
}

/** Where a character of a line sits across the page. */
export function offsetX(line: TextLine, offset: number): number {
  for (const span of line.spans ?? []) {
    if (offset < span.start) return span.left;
    if (offset <= span.start + span.length && span.length > 0) {
      return span.left + (span.width * (offset - span.start)) / span.length;
    }
  }
  if (!line.spans?.length) return line.left + ((line.right - line.left) * offset) / Math.max(1, line.text.length);
  return line.right;
}

/** A page's lines, read from the PDF. */
async function readLines(pdf: PDFDocumentProxy, pageNumber: number, size: PageSize): Promise<TextLine[]> {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  return toLines(toRawItems(content.items, size.height, page.getViewport({ scale: 1 }).transform));
}

interface LinkAnnotation {
  subtype?: string;
  rect?: number[];
  url?: string;
  unsafeUrl?: string;
  dest?: string | unknown[] | null;
}

/** Names that LaTeX and the large publishers give the targets of citation links. */
const CITATION_DEST = /^(cite\.|bib|ref-|b\d|cr\d|r\d|ref\d|rf\d|c\d+$)|\.ref\d|[_.-]bib[_.-]?\d/i;

/** The links pdf.js found on a page, as page fractions. `toPoint` maps a PDF point to the view. */
export function linksFromAnnotations(
  annotations: unknown[],
  toPoint: (x: number, y: number) => number[],
  width: number,
  height: number,
): PageLink[] {
  const links: PageLink[] = [];
  for (const annotation of annotations as LinkAnnotation[]) {
    if (annotation.subtype !== "Link" || !annotation.rect || annotation.rect.length < 4) continue;
    const [x1, y1] = toPoint(annotation.rect[0], annotation.rect[1]);
    const [x2, y2] = toPoint(annotation.rect[2], annotation.rect[3]);
    const rect = {
      x: Math.min(x1, x2) / width,
      y: Math.min(y1, y2) / height,
      w: Math.abs(x2 - x1) / width,
      h: Math.abs(y2 - y1) / height,
    };
    if (!(rect.w > 0 && rect.h > 0)) continue;
    const url = annotation.url;
    if (url && /^(https?:|mailto:)/i.test(url)) links.push({ rect, url, citation: false });
    else if (annotation.dest) {
      const named = typeof annotation.dest === "string" ? annotation.dest : "";
      links.push({ rect, dest: annotation.dest, citation: CITATION_DEST.test(named) });
    }
  }
  return links;
}

/** A page's lines as one run of text, with a way back from a stretch of it to places on the page. */
export function pageText(lines: TextLine[], size: PageSize): { text: string; rects: (start: number, end: number) => Rect[] } {
  const starts: number[] = [];
  let text = "";
  for (const line of lines) {
    starts.push(text.length);
    text += `${line.text} `;
  }
  // Words broken across two lines have a place on both.
  const rects = (start: number, end: number) =>
    lines.flatMap((line, index) => {
      const from = Math.max(start, starts[index]) - starts[index];
      const to = Math.min(end, starts[index] + line.text.length) - starts[index];
      if (to <= from) return [];
      const left = offsetX(line, from);
      const right = offsetX(line, to);
      if (right - left < 1) return [];
      return [
        {
          x: (left - 1) / size.width,
          y: (line.top - 1) / size.height,
          w: (right - left + 2) / size.width,
          h: (line.bottom - line.top + 2) / size.height,
        },
      ];
    });
  return { text, rects };
}

/** The citations in a page's lines, as links to entries of the reference list read from the text. */
export function linksFromText(lines: TextLine[], entries: RefEntry[], size: PageSize): PageLink[] {
  const { text, rects } = pageText(lines, size);
  return findMarkers(text, entries).flatMap((marker) =>
    rects(marker.start, marker.end).map((rect) => ({ rect, entry: marker.entry, citation: true })),
  );
}

export const rectsOverlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Everything that can be clicked in a paper, page by page. */
interface LinkIndex {
  pages: PageLink[][];
  /** The reference list, when it had to be read from the text. */
  entries: RefEntry[];
  /** The page the reference list starts on, when it is known. */
  referencesPage: number | null;
}

/** Where a link goes: a page, how far down it, and the reference entry found there. */
export interface LinkTarget {
  page: number;
  /** PDF units from the top of the page. */
  top: number;
  /** The entry of the reference list, when the link is a citation. */
  text?: string;
  /** What to point out there: the reference entry, or the figure, table or equation. */
  box?: PageBox;
  object?: PaperObject;
}

export interface LinkReader {
  index: LinkIndex;
  /** Where a link goes. The answer is kept, so asking again on every hover costs nothing. */
  target: (link: PageLink) => Promise<LinkTarget | null>;
  /** The lines of a page, counted from 1. */
  lines: (page: number) => Promise<TextLine[]>;
  /** The paper's figures, tables and numbered equations. */
  objects: PaperObject[];
}

/**
 * Read every link in a paper. The PDF's own links are used when it has them for its citations;
 * otherwise the reference list is read from the text and the citations in the body are matched
 * to its entries.
 */
export async function readLinks(pdf: PDFDocumentProxy, sizes: PageSize[]): Promise<LinkReader> {
  const pages: PageLink[][] = [];
  for (let number = 1; number <= sizes.length; number += 1) {
    try {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const annotations = await page.getAnnotations();
      pages.push(
        linksFromAnnotations(annotations, (x, y) => viewport.convertToViewportPoint(x, y), viewport.width, viewport.height),
      );
    } catch {
      pages.push([]);
    }
  }

  const lineCache = new Map<number, Promise<TextLine[]>>();
  const linesOf = (number: number) => {
    let lines = lineCache.get(number);
    if (!lines) {
      lines = readLines(pdf, number, sizes[number - 1]).catch(() => []);
      lineCache.set(number, lines);
    }
    return lines;
  };

  const index: LinkIndex = { pages, entries: [], referencesPage: null };
  // Some files name places for their links that they don't hold: such links lead nowhere.
  const cited = pages.flat().filter((link) => link.citation && link.dest);
  const some = [0, 0.25, 0.5, 0.75, 1].flatMap((part) => cited[Math.round(part * (cited.length - 1))] ?? []);
  const places = await Promise.all(some.map((link) => resolveDest(pdf, link.dest!, sizes)));
  const linked = places.some(Boolean);
  if (!linked) pages.forEach((links, at) => (pages[at] = links.filter((link) => !link.citation)));
  if (!linked) {
    // No citation links in the file: read the list and find the citations in the text.
    const all = await Promise.all(sizes.map((_, at) => linesOf(at + 1)));
    const list = parseReferences(
      all,
      sizes.map((size) => size.width),
    );
    index.entries = list.entries;
    index.referencesPage = list.start?.page ?? null;
    if (list.entries.length && list.start) {
      const start = list.start;
      all.forEach((lines, at) => {
        const number = at + 1;
        if (number > start.page) return;
        const body = number === start.page ? lines.slice(0, Math.max(0, start.index - 1)) : lines;
        for (const link of linksFromText(body, list.entries, sizes[at])) {
          // The file's own link at the same spot, if it has one, goes to a page rather than to
          // the entry; the entry is the better answer. Links out of the paper are kept.
          if (pages[at].some((other) => other.url && rectsOverlap(other.rect, link.rect))) continue;
          pages[at] = pages[at].filter((other) => !other.dest || !rectsOverlap(other.rect, link.rect));
          pages[at].push(link);
        }
      });
    }
  }

  // The page the list starts on tells a citation from a link to a section or a figure when the
  // link's name does not. Only looked for when such a link is asked about.
  let listPage: Promise<number | null> | null = null;
  const referencesPage = () => {
    listPage ??= (async () => {
      if (index.referencesPage) return index.referencesPage;
      for (let number = sizes.length; number >= 1; number -= 1) {
        const lines = await linesOf(number);
        if (lines.some((line) => line.text.length < 40 && HEADING.test(line.text))) return number;
      }
      return null;
    })();
    return listPage;
  };

  const targets = new Map<PageLink, Promise<LinkTarget | null>>();
  const find = async (link: PageLink): Promise<LinkTarget | null> => {
    if (link.entry !== undefined) {
      const entry = index.entries[link.entry];
      return entry ? { page: entry.page, top: entry.top, text: entry.text, box: entry.box } : null;
    }
    if (!link.dest) return null;
    const place = await resolveDest(pdf, link.dest, sizes);
    if (!place) return null;
    const target: LinkTarget = { page: place.page, top: place.top };
    const found = entryAt(await linesOf(place.page), place, sizes[place.page - 1].width);
    if (!found) return target;
    let citation = link.citation;
    if (!citation && looksLikeReference(found.text)) {
      const from = await referencesPage();
      citation = from !== null && place.page >= from;
    }
    return citation ? { ...target, top: found.box.top, text: found.text, box: found.box } : target;
  };
  return {
    index,
    lines: linesOf,
    objects: [],
    target: (link) => {
      let target = targets.get(link);
      if (!target) {
        target = find(link).catch(() => null);
        targets.set(link, target);
      }
      return target;
    },
  };
}
