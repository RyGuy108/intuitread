import type { PDFDocumentProxy } from "pdfjs-dist";

import { findNumberedEquations } from "./equations";
import { findCaptions, type CaptionEntry } from "./gallery";
import type { Box } from "./geometry";
import type { PageSize } from "./pdf";
import { pageText, readLinks, rectsOverlap, type LinkReader, type PageLink, type TextLine } from "./references";
import type { Block } from "./structure";

/**
 * The figures, tables and numbered equations of a paper, and every place its text names one.
 * "As Figure 3 shows" becomes a link that knows what Figure 3 is, so it can be shown right there.
 */

export interface PaperObject {
  kind: "figure" | "table" | "equation";
  /** "Figure 3", "Table 2", "Equation 5" */
  label: string;
  /** The printed caption. Equations have none. */
  caption: string;
  /** Counted from 1. */
  page: number;
  /** What to cut out of the page, or null when it could not be told apart from the text. */
  box: Box | null;
  /** A part to leave out of the picture: an equation's number, which its label says already. */
  omit?: Box;
  /** All of it on the page, caption included. */
  region: Box;
  /** For figures and tables: how to find the exact place once the page is drawn. */
  refine?: CaptionEntry["refine"];
  text?: Box[];
}

const NUMBER = String.raw`(?:[A-Z]\.?)?\d{1,3}(?:\.\d{1,3})?`;
/** A part, as in "3b", "3(b)" or "3 (left)": it belongs to the figure as a whole. */
const PART = String.raw`(?:[a-z](?![\p{L}\d])|\s?\([a-z]\))?`;
const ITEM = String.raw`(?:\(\s*${NUMBER}[a-z]?\s*\)|${NUMBER}${PART}|[IVX]+(?![\p{L}\d]))`;
const NAMED = new RegExp(String.raw`(?<![\p{L}\d])(fig(?:ure)?s?|tab(?:le)?s?|eqn?s?|equations?)\b\.?\s*(${ITEM})`, "giu");
const MORE = new RegExp(String.raw`^\s*(,\s*and|,\s*or|,|and|or|to|&|[-\u2013\u2014])\s*(${ITEM})`, "iu");
/** "from (5)": papers often name an equation by its number alone, after one of these words. */
const BARE = new RegExp(String.raw`\b(?:in|from|using|see|into|via|minimi[sz]ing|maximi[sz]ing|optimi[sz]ing)\s+(\(\s*${NUMBER}[a-z]?\s*\))`, "giu");

type Kind = PaperObject["kind"];
const kindOf = (word: string): Kind => (/^f/i.test(word) ? "figure" : /^t/i.test(word) ? "table" : "equation");
const labelOf = (kind: Kind, number: string) => `${kind[0].toUpperCase()}${kind.slice(1)} ${number}`;
const keyOf = (label: string) => label.toLowerCase().replace(/([a-z])\.(?=\d)/g, "$1");

export interface Mention {
  start: number;
  end: number;
  object: PaperObject;
}

/** Every place in a stretch of text that names one of the objects. Names of anything else are left out. */
export function findMentions(text: string, objects: PaperObject[]): Mention[] {
  const byLabel = new Map<string, PaperObject>();
  for (const object of objects) if (!byLabel.has(keyOf(object.label))) byLabel.set(keyOf(object.label), object);
  const lookUp = (kind: Kind, item: string): PaperObject | undefined => {
    const number = item.replace(/^\(|\)$/g, "").replace(/\s?\(.*$/, "").trim();
    return (
      byLabel.get(keyOf(labelOf(kind, number))) ??
      byLabel.get(keyOf(labelOf(kind, number.replace(/[a-z]$/, "")))) ??
      // "Eq. (3)" for a pair printed as (3a) and (3b).
      (kind === "equation" ? byLabel.get(keyOf(labelOf(kind, `${number}a`))) : undefined)
    );
  };
  const mentions: Mention[] = [];
  for (const match of text.matchAll(NAMED)) {
    const [whole, word, first] = match;
    const kind = kindOf(word);
    let end = match.index + whole.length;
    const object = lookUp(kind, first);
    if (object) mentions.push({ start: match.index, end, object });
    // "Figures 2 and 3", "Eqs. (12)–(14)", "Eq. 2, 3", and "Table 3 and 4", as some write it. But
    // after a singular "Table 2" a comma and a number more likely lead to a count of something.
    const several = /s$/i.test(word) || kind === "equation";
    for (let more = MORE.exec(text.slice(end)); more; more = MORE.exec(text.slice(end))) {
      if (!several && !/^(?:and|or|&)$/i.test(more[1])) break;
      const next = lookUp(kind, more[2]);
      const start = end + more[0].length - more[2].length;
      end += more[0].length;
      if (next) mentions.push({ start, end, object: next });
    }
  }
  for (const match of text.matchAll(BARE)) {
    const end = match.index + match[0].length;
    const object = lookUp("equation", match[1]);
    if (object) mentions.push({ start: end - match[1].length, end, object });
  }
  return mentions;
}

const union = (a: Box, b: Box): Box => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});

function findObjects(structure: Block[][], lines: TextLine[][], sizes: PageSize[]): PaperObject[] {
  const captioned = findCaptions(structure, sizes).flatMap(({ kind, label, caption, page, box, captionBox, refine, text }): PaperObject[] =>
    captionBox ? [{ kind, label, caption, page, box, refine, text, region: box ? union(box, captionBox) : captionBox }] : [],
  );
  const equations = findNumberedEquations(
    lines,
    sizes.map((size) => size.width),
  ).map(({ number, page, box, numberBox, meaning }): PaperObject => {
    return { kind: "equation", label: labelOf("equation", number), caption: "", page, box: meaning ? union(box, meaning) : box, omit: numberBox ?? undefined, region: box };
  });
  return [...captioned, ...equations];
}

/** The links on one page that name an object, one for each line a name is on. */
export function objectLinks(lines: TextLine[], page: number, objects: PaperObject[], size: PageSize): PageLink[] {
  const { text, rects } = pageText(lines, size);
  return findMentions(text, objects).flatMap(({ start, end, object }) => {
    const { left, right, top, bottom } = object.region;
    return rects(start, end)
      .filter((rect) => {
        // "Figure 3" at the head of its own caption names what is already there.
        if (object.kind === "equation" || object.page !== page) return true;
        const x = (rect.x + rect.w / 2) * size.width;
        const y = (rect.y + rect.h / 2) * size.height;
        return x < left || x > right || y < top || y > bottom;
      })
      .map((rect) => ({ rect, object, citation: false }));
  });
}

/** Names LaTeX gives the target of a link to an equation. */
const EQUATION_DEST = /^(?:equation|subequation|eq|disp-formula|AMS)\b/i;

/** Every link in a paper, with the ones that name a figure, table or equation knowing which it is. */
export async function readPaperLinks(pdf: PDFDocumentProxy, sizes: PageSize[], structure: Block[][]): Promise<LinkReader> {
  const reader = await readLinks(pdf, sizes);
  const lines = await Promise.all(sizes.map((_, index) => reader.lines(index + 1)));
  const objects = findObjects(structure, lines, sizes);
  if (!objects.length) return reader;
  const pages = reader.index.pages.map((links, index) => {
    // The file's own link covers only the number and leads to a place, not a thing, so ours is the
    // better one. Citations and web links stay.
    const own = objectLinks(lines[index], index + 1, objects, sizes[index]).filter(
      (link) => !links.some((other) => (other.citation || other.url) && rectsOverlap(other.rect, link.rect)),
    );
    return [...links.filter((link) => link.citation || link.url || !own.some((other) => rectsOverlap(other.rect, link.rect))), ...own];
  });
  const equations = objects.filter((object) => object.kind === "equation");
  return {
    ...reader,
    objects,
    index: { ...reader.index, pages },
    target: async (link) => {
      if (link.object) return targetOf(link.object);
      const target = await reader.target(link);
      if (!target || target.text || typeof link.dest !== "string" || !EQUATION_DEST.test(link.dest)) return target;
      // "(5)" on its own, linked by the file: the equation where the link lands.
      const distance = ({ region }: PaperObject) => Math.max(region.top - target.top, target.top - region.bottom, 0);
      const near = equations.filter((each) => each.page === target.page && distance(each) < 30).sort((a, b) => distance(a) - distance(b));
      // "equation.2.5" is number 5 in section 2, printed (5) or (2.5): this settles equations set close together.
      const named = near.find(({ label }) => new RegExp(`\\.${label.replace(/^\D+/, "").replace(/\./g, "\\.").replace(/a$/, "a?")}$`).test(link.dest as string));
      const found = named ?? near[0];
      return found ? targetOf(found) : target;
    },
  };
}

function targetOf(object: PaperObject) {
  return { page: object.page, top: object.region.top, box: object.region, object };
}
