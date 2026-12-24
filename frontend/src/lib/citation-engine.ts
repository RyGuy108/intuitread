/**
 * Formats citations with Citation.js (citeproc-js and the official CSL styles underneath). The
 * library is about 1 MB, so it is imported the first time a citation is asked for, not with the
 * reader. APA, Harvard and Vancouver ship with it; the other styles are CSL files in /public/csl.
 */
import { citeKey, entryType, titleInStyle, toCsl, type CitablePaper, type Locator } from "./citation";

export interface Formatter {
  /** "(Vaswani et al., 2017)", or with a locator "(Vaswani et al., 2017, p. 3)". */
  inText: (paper: CitablePaper, style: string, locator?: Locator | null) => string;
  /** The full reference list entry, as plain text and as HTML (italics kept). */
  reference: (paper: CitablePaper, style: string) => { text: string; html: string };
  bibtex: (paper: CitablePaper, dialect: "bibtex" | "biblatex") => string;
  ris: (paper: CitablePaper) => string;
}

const BUNDLED = new Set(["apa", "harvard1", "vancouver"]);

type CiteClass = new (data: unknown[]) => { format: (kind: string, options?: Record<string, unknown>) => string };
interface Engine {
  Cite: CiteClass;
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
    const csl = plugins.config.get("@csl") as unknown as { styles: Engine["styles"] };
    return { Cite: core.Cite as unknown as CiteClass, styles: csl.styles };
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
export function loadStyle(id: string): Promise<void> {
  if (BUNDLED.has(id)) return loadEngine().then(() => undefined);
  let pending = fetching.get(id);
  if (!pending) {
    pending = (async () => {
      const loaded = await loadEngine();
      if (loaded.styles.has(id)) return;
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
      .replace(/<(\/?)(i|b|em|strong|sup|sub)>/gi, "\u0001$1$2\u0002")
      .replace(/<[^>]*>/g, "")
      .replace(/\u0001/g, "<")
      .replace(/\u0002/g, ">"),
  );
}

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
  const { Cite } = await loadEngine();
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
      const cite = one({ ...paper, title: titleInStyle(paper, styleId) });
      const text = clean(cite.format("bibliography", { style: styleId, format: "text", lang: "en-US" }));
      const html = safeReferenceHtml(cite.format("bibliography", { style: styleId, format: "html", lang: "en-US" }));
      // A numbered style starts its entry "[1]" or "1."; the number is the reader's to give.
      // The preprint's number already reads "arXiv:1706.03762"; some styles put "arXiv:" before it again.
      const strip = (value: string) => value.replace(/^(\[1\]|1\.|\(1\))\s*/, "").replace(/arXiv:\s*arXiv:/g, "arXiv:");
      return { text: strip(text), html: strip(html) };
    },
    bibtex(paper, dialect) {
      // Citation.js leaves "&" bare inside a group's name, which stops LaTeX: escape it.
      const entry = one(paper)
        .format(dialect)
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
