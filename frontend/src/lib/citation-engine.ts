/**
 * Formats citations with Citation.js (citeproc-js and the official CSL styles underneath). The
 * library is about 1 MB, so it is imported the first time a citation is asked for, not with the
 * reader. APA, Harvard and Vancouver ship with it; the other styles are CSL files in /public/csl,
 * or were added by the reader (see `cite-styles.ts`).
 */
import { citeKey, entryType, titleInStyle, toCsl, type CitablePaper, type Locator } from "./citation";
import { addedStyles, findStyle } from "./cite-styles";

/** An entry of a whole reference list. */
export interface ListEntry<T> {
  paper: T;
  /** The number as the style writes it, "[1]" or "1.", or "" in a style without numbers. */
  label: string;
  text: string;
  html: string;
}

/** One in-text citation of a document. */
export interface CiteItem {
  key: string;
  locator?: Locator | null;
  /** Added at the end, inside the brackets: ", Figure 3". */
  suffix?: string;
  /** Leave the author out, whose name is in the sentence already. */
  noAuthor?: boolean;
}

export interface Formatter {
  /** "(Vaswani et al., 2017)", or with a locator "(Vaswani et al., 2017, p. 3)". */
  inText: (paper: CitablePaper, style: string, locator?: Locator | null) => string;
  /** The full reference list entry, as plain text and as HTML (italics kept). */
  reference: (paper: CitablePaper, style: string) => { text: string; html: string };
  /** A whole reference list: in the style's own order, and with 2020a and 2020b told apart. The
   * papers need keys of their own (`withUniqueKeys`). A numbered style keeps the order given. */
  list: <T extends CitablePaper>(papers: T[], style: string) => ListEntry<T>[];
  /** Every in-text citation of a document as HTML, in order. Together they get the right numbers,
   * and 2020a and 2020b apart. The papers need keys of their own. */
  inTexts: (papers: CitablePaper[], cites: CiteItem[], style: string) => string[];
  bibtex: (paper: CitablePaper, dialect: "bibtex" | "biblatex") => string;
  ris: (paper: CitablePaper) => string;
}

const BUNDLED = new Set(["apa", "harvard1", "vancouver"]);

type CiteClass = new (data: unknown[]) => { format: (kind: string, options?: Record<string, unknown>) => string };
interface Processor {
  rebuildProcessorState: (clusters: unknown[], format: string, uncited: string[]) => Array<[string, number, string]>;
}
interface Engine {
  Cite: CiteClass;
  processor: (data: unknown[], style: string, lang: string, format: string) => Processor;
  styles: { has: (id: string) => boolean; add: (id: string, xml: string) => void };
}

let engine: Promise<Engine> | null = null;

function loadEngine(): Promise<Engine> {
  engine ??= (async () => {
    const core = await import("@citation-js/core");
    await Promise.all([import("@citation-js/plugin-csl"), import("@citation-js/plugin-bibtex"), import("@citation-js/plugin-ris")]);
    const plugins = core.plugins as unknown as { config: { get: (name: string) => Record<string, unknown> } };
    // Use the paper's key as the BibTeX key, as it is, instead of a generated one.
    const bibtex = plugins.config.get("@bibtex") as { format: { useIdAsLabel: boolean; checkLabel: boolean } };
    bibtex.format.useIdAsLabel = true;
    bibtex.format.checkLabel = false;
    const csl = plugins.config.get("@csl") as unknown as { styles: Engine["styles"]; engine: Engine["processor"] };
    return { Cite: core.Cite as unknown as CiteClass, styles: csl.styles, processor: csl.engine };
  })();
  // A failed download must not be remembered: the next try should load again.
  engine.catch(() => (engine = null));
  return engine;
}

/** Register a CSL style from its XML (the tests read the files from disk this way). */
export async function registerStyle(id: string, xml: string): Promise<void> {
  const loaded = await loadEngine();
  if (!loaded.styles.has(id)) loaded.styles.add(id, xml);
}

const fetching = new Map<string, Promise<void>>();

/** Make a style ready to use, fetching its CSL file the first time. */
function loadStyle(id: string): Promise<void> {
  if (BUNDLED.has(id)) return loadEngine().then(() => undefined);
  let pending = fetching.get(id);
  if (!pending) {
    pending = (async () => {
      const loaded = await loadEngine();
      if (loaded.styles.has(id)) return;
      const added = addedStyles().find((style) => style.id === id);
      if (added) return loaded.styles.add(id, added.xml);
      const response = await fetch(`/csl/${id}.csl`);
      if (!response.ok) throw new Error(`The ${id} citation style could not be loaded.`);
      loaded.styles.add(id, await response.text());
    })();
    pending.catch(() => fetching.delete(id));
    fetching.set(id, pending);
  }
  return pending;
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/** Keep only the markup a reference uses (italics, bold, super- and subscript). */
export function safeReferenceHtml(html: string): string {
  return clean(
    html
      .replace(/[\u0001\u0002]/g, "")
      .replace(/<(\/?)(i|b|em|strong|sup|sub)>/gi, "\u0001$1$2\u0002")
      .replace(/<[^>]*>/g, "")
      // One that is never closed would take the ">" of the markup after it.
      .replace(/</g, "&lt;")
      .replace(/\u0001/g, "<")
      .replace(/\u0002/g, ">"),
  );
}

/** The number that a style puts before an entry, in a column of its own. */
const MARGIN = /<div class="csl-left-margin">([\s\S]*?)<\/div>/;
// The preprint's number already reads "arXiv:1706.03762"; some styles put "arXiv:" before it again.
const once = (value: string) => value.replace(/arXiv:\s*arXiv:/g, "arXiv:");

const NUMBER = /^(\[\d+\]|\(\d+\)|\d{1,3}[.)]?)\s+/;

/** An entry without its number, which is the reader's to give or is shown beside it. */
function entryParts(rawText: string, rawHtml: string, numeric: boolean | undefined): { label: string; text: string; html: string } {
  const margin = MARGIN.exec(rawHtml);
  const text = clean(rawText);
  if (!margin && numeric) {
    // A few styles write the number into the entry itself.
    const html = safeReferenceHtml(rawHtml);
    const label = NUMBER.exec(text)?.[1] ?? "";
    return { label, text: once(text.replace(NUMBER, "")), html: once(html.replace(NUMBER, "")) };
  }
  const label = margin ? clean(margin[1].replace(/<[^>]*>/g, "")) : "";
  return {
    label,
    text: once(label && text.startsWith(label) ? text.slice(label.length).trim() : text),
    html: once(safeReferenceHtml(rawHtml.replace(MARGIN, ""))),
  };
}

const baseOf = (style: string) => addedStyles().find((added) => added.id === style)?.base ?? style;

/** Letters that have no LaTeX command: not Latin, Greek or signs. */
const OTHER_SCRIPTS = /[^\u0000-\u03ff\u1e00-\u2bff\ufb00-\ufb06]+/gu;

/** arXiv's own form for a preprint: @misc with eprint and archivePrefix, which BibTeX styles read. */
function arxivEntry(entry: string, paper: CitablePaper, dialect: "bibtex" | "biblatex"): string {
  const lines = entry
    .trimEnd()
    .split("\n")
    .filter((line) => !/^\s*(publisher|number|institution|organization)\s*=/.test(line));
  const close = lines.pop() ?? "}";
  lines[0] = lines[0].replace(/^@\w+\{/, dialect === "biblatex" ? "@online{" : "@misc{");
  const extra =
    dialect === "biblatex"
      ? [`\teprint = {${paper.arxiv_id}},`, "\teprinttype = {arXiv},"]
      : [`\teprint = {${paper.arxiv_id}},`, "\tarchivePrefix = {arXiv},"];
  return [...lines, ...extra, close].join("\n");
}

export async function loadFormatter(style?: string): Promise<Formatter> {
  const { Cite, processor } = await loadEngine();
  if (style) await loadStyle(style);
  const one = (paper: CitablePaper) => new Cite([toCsl(paper)]);
  return {
    inText(paper, styleId, locator) {
      const id = citeKey(paper);
      const entry = locator ? { id, locator: locator.value.replace("-", "–"), label: "page" } : id;
      return clean(one(paper).format("citation", { style: styleId, format: "text", lang: "en-US", entry }));
    },
    reference(paper, styleId) {
      // The key is made from the title as it was, so it does not change with the style.
      const cite = one({ ...paper, cite_key: citeKey(paper), title: titleInStyle(paper, styleId, baseOf(styleId)) });
      const { text, html } = entryParts(
        cite.format("bibliography", { style: styleId, format: "text", lang: "en-US" }),
        cite.format("bibliography", { style: styleId, format: "html", lang: "en-US" }),
        findStyle(styleId).numeric,
      );
      return { text, html };
    },
    list(papers, styleId) {
      const base = baseOf(styleId);
      const numeric = findStyle(styleId).numeric;
      const byKey = new Map(papers.map((paper) => [citeKey(paper), paper]));
      const cite = new Cite(papers.map((paper) => toCsl({ ...paper, cite_key: citeKey(paper), title: titleInStyle(paper, styleId, base) })));
      const entries = (format: string) =>
        cite.format("bibliography", { style: styleId, format, lang: "en-US", asEntryArray: true }) as unknown as Array<[string, string]>;
      const texts = new Map(entries("text"));
      return entries("html").flatMap(([key, html]) => {
        const paper = byKey.get(key);
        return paper ? [{ paper, ...entryParts(texts.get(key) ?? "", html, numeric) }] : [];
      });
    },
    inTexts(papers, cites, styleId) {
      if (!cites.length) return [];
      // Through Citation.js once, which tidies the data the way the other calls get it.
      const data = (new Cite(papers.map(toCsl)) as unknown as { data: unknown[] }).data;
      const clusters = cites.map(({ key, locator, suffix, noAuthor }, index) => ({
        citationID: String(index),
        citationItems: [
          {
            id: key,
            ...(locator ? { locator: locator.value.replace("-", "–"), label: "page" } : {}),
            ...(suffix ? { suffix } : {}),
            ...(noAuthor ? { "suppress-author": true } : {}),
          },
        ],
        properties: { noteIndex: 0 },
      }));
      const written = processor(data, styleId, "en-US", "html").rebuildProcessorState(clusters, "html", []);
      return written.map(([, , html]) => safeReferenceHtml(html));
    },
    bibtex(paper, dialect) {
      // Citation.js escapes the formulas of a title, and drops the letters of other scripts. Both are
      // kept out of its way, and put back in the entry.
      const held: string[] = [];
      const hold = (text: string) => `qzheld${held.push(text) - 1}zq`;
      const safe = (text: string) => text.replace(OTHER_SCRIPTS, hold);
      const entry = one({
        ...paper,
        cite_key: citeKey(paper),
        title: safe(paper.title.replace(/\$[^$]+\$/g, hold)),
        authors: paper.authors.map(safe),
        venue: paper.venue && safe(paper.venue),
        publisher: paper.publisher && safe(paper.publisher),
      })
        .format(dialect)
        .replace(/qzheld(\d+)zq/g, (_, index: string) => (held[Number(index)].startsWith("$") ? `{${held[Number(index)]}}` : held[Number(index)]))
        // Citation.js leaves "&" bare inside a group's name, which stops LaTeX: escape it.
        .trim()
        // The address is in "url" already; repeating it here prints it twice.
        .replace(/^\s*howpublished\s*=.*\n/gm, "")
        .replace(/^(\s*(?:author|editor)\s*=.*)$/gm, (line) => line.replace(/(?<!\\)&/g, "\\&"));
      if (paper.arxiv_id && entryType(paper) === "article") return arxivEntry(entry, paper, dialect);
      // The publisher of a proceedings volume is its publisher; "organization" is the sponsor.
      return /^@inproceedings/i.test(entry) && !/^\s*publisher\s*=/m.test(entry)
        ? entry.replace(/^(\s*)organization(\s*=)/m, "$1publisher$2")
        : entry;
    },
    ris(paper) {
      return one(paper).format("ris").trim() + "\n";
    },
  };
}
