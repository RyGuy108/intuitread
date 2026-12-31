/**
 * Citing a paper: the reference data, BibTeX keys, LaTeX commands and page numbers. Everything
 * here is small and synchronous. The formatting itself (APA, IEEE, BibTeX...) is done by
 * Citation.js in `citation-engine.ts`, which is loaded only when a citation is first shown.
 */

export interface CitablePaper {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  /** Used to tell a name from an ordinary word when a style lower-cases the title. */
  abstract?: string | null;
  doi: string | null;
  arxiv_id: string | null;
  source_url: string | null;
  published_url?: string | null;
  volume?: string | null;
  issue?: string | null;
  page_range?: string | null;
  publisher?: string | null;
  entry_type?: string | null;
  cite_key?: string | null;
}

/** The kinds of work a reader can choose, as citation styles (CSL) name them. */
export const ENTRY_TYPES: Array<{ value: string; label: string; venueLabel: string }> = [
  { value: "article-journal", label: "Journal article", venueLabel: "Journal" },
  { value: "paper-conference", label: "Conference paper", venueLabel: "Proceedings" },
  { value: "article", label: "Preprint", venueLabel: "Repository" },
  { value: "chapter", label: "Book chapter", venueLabel: "Book" },
  { value: "book", label: "Book", venueLabel: "Series" },
  { value: "thesis", label: "Thesis", venueLabel: "University" },
  { value: "report", label: "Report", venueLabel: "Institution" },
  { value: "dataset", label: "Dataset", venueLabel: "Repository" },
  { value: "webpage", label: "Website", venueLabel: "Site" },
];

/** Names and adjectives made from names that keep their capital in a sentence-case title. */
const PROPER = new Set(
  (
    "abelian african american arabic asian australian bayes bayesian bernoulli bible boltzmann boolean brazilian brownian canada " +
    "canadian cartesian china chinese darwinian dutch earth einstein english euclidean euler europe european fourier french gauss gaussian " +
    "german germany gibbs greek hamiltonian hebrew hilbert hindi india indian italian japan japanese jupiter kalman korean lagrangian " +
    "laplace laplacian latin lipschitz lyapunov markov markovian mars milky monte carlo newton newtonian nash pareto poisson " +
    "portuguese riemannian russian shannon spanish turing twitter wikipedia africa america asia australia france google facebook " +
    "january february april june july august september october november december covid"
  ).split(" "),
);
const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "is", "nor", "of", "on", "or", "over", "the", "to", "up", "via", "vs", "with"]);

/**
 * A title in sentence case, as APA, IEEE, Nature and Vancouver print it: "Attention is all you
 * need". Acronyms and names with capitals inside (BERT, PyTorch) stay as they are. For other
 * words the paper's abstract shows whether the capital belongs to the word; without that, only
 * well-known names keep it. A title that is already in sentence case is left alone.
 */
export function sentenceCase(title: string, abstract?: string | null): string {
  const main = title.split(/\s+/).filter((word) => /^\p{L}/u.test(word) && !SMALL.has(word.toLowerCase()));
  const capitals = main.slice(1).filter((word) => /^\p{Lu}/u.test(word)).length;
  if (main.length < 3 ? capitals < main.length - 1 || !capitals : capitals < (main.length - 1) * 0.6) return title;
  // Words inside a sentence of the abstract (not after a full stop) show their own case.
  const lower = new Set<string>();
  const upper = new Set<string>();
  for (const match of (abstract ?? "").matchAll(/(?<=[\p{L}\p{N},;)]\s)\p{L}[\p{L}'’]*/gu)) {
    (/^\p{Lu}/u.test(match[0]) ? upper : lower).add(match[0].toLowerCase());
  }
  let opens = true;
  // Formulas and protected {Names} are kept whole.
  return title.replace(/\$[^$]*\$|\{[^}]*\}|\p{L}[\p{L}\p{N}'’]*|[:?!.](?=\s)/gu, (token) => {
    if (/^[:?!.]$/.test(token)) {
      opens = true;
      return token;
    }
    const first = opens;
    opens = false;
    if (!/^\p{Lu}[\p{Ll}'’]*$/u.test(token) || first) return token;
    const word = token.toLowerCase();
    if (token.length === 1 && word !== "a") return token; // "Vitamin D", "Type I"
    const named = PROPER.has(word.replace(/['’]s$/, "")) || (upper.has(word) && !lower.has(word));
    return named ? token : word;
  });
}

/** Styles that print article titles in sentence case, which the CSL files leave to the data. */
const SENTENCE_CASE = new Set(["apa", "ieee", "nature", "vancouver"]);
/** `base` is the style whose rules this one uses: a journal can follow APA under its own name. */
export const titleInStyle = (paper: CitablePaper, style: string, base = style): string =>
  SENTENCE_CASE.has(base) ? sentenceCase(paper.title, paper.abstract) : paper.title;

export interface CslName {
  family?: string;
  given?: string;
  suffix?: string;
  literal?: string;
}

const PARTICLES = new Set([
  "van", "von", "der", "den", "de", "del", "della", "di", "da", "dos", "das", "du", "la", "le", "el", "al",
  "bin", "ibn", "ter", "ten", "zu", "zur", "af", "av", "st.", "y",
]);
const SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv)$/i;

/**
 * Split a stored author name into family and given names. Names are stored the way they are
 * written: "Ashish Vaswani", "Le Cun, Yann" when the family name has more than one word, and
 * "{LIGO Scientific Collaboration}" for a group, as in BibTeX.
 */
export function parseName(raw: string): CslName {
  const name = raw.trim().replace(/\s+/g, " ");
  const group = /^\{(.+)\}$/.exec(name);
  if (group) return { literal: group[1] };
  if (name.includes(",")) {
    const [family, ...rest] = name.split(",").map((part) => part.trim());
    const suffix = rest.length > 1 && SUFFIX.test(rest[0]) ? rest.shift() : undefined;
    const given = rest.join(" ").trim();
    return { family, ...(given ? { given } : {}), ...(suffix ? { suffix } : {}) };
  }
  const parts = name.split(" ");
  if (parts.length === 1) return { family: name };
  let suffix: string | undefined;
  if (parts.length > 2 && SUFFIX.test(parts[parts.length - 1])) suffix = parts.pop();
  let start = parts.length - 1;
  while (start > 1 && PARTICLES.has(parts[start - 1].toLowerCase()) && parts[start - 1] === parts[start - 1].toLowerCase()) start -= 1;
  return { family: parts.slice(start).join(" "), given: parts.slice(0, start).join(" "), ...(suffix ? { suffix } : {}) };
}

/** Letters Unicode does not take apart into a plain letter and an accent. */
const WHOLE: Record<string, string> = { ł: "l", ø: "o", đ: "d", ð: "d", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th" };
const ascii = (text: string) =>
  text
    .toLowerCase()
    .replace(/[łøđðıßæœþ]/g, (letter) => WHOLE[letter])
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "");

/** "vaswani2017attention": first author's surname, year, first real word of the title. */
export function defaultCiteKey(paper: CitablePaper): string {
  const first = paper.authors[0] ? parseName(paper.authors[0]) : null;
  const surname = first ? (first.literal ?? first.family ?? "").split(/[\s-]+/).filter((w) => !PARTICLES.has(w.toLowerCase())) : [];
  const author = ascii(first?.literal ? surname[0] ?? "" : surname.at(-1) ?? "") || "unknown";
  const skip = new Set(["a", "an", "the", "on", "of", "in", "for", "to", "and", "towards", "toward"]);
  const word = paper.title.split(/[\s:\-–—]+/).map(ascii).find((w) => w && !skip.has(w)) ?? "paper";
  return `${author}${paper.year ?? ""}${word}`;
}

/** The BibTeX key: the reader's own when they set one, otherwise made from the details. */
export const citeKey = (paper: CitablePaper): string => paper.cite_key?.trim() || defaultCiteKey(paper);

/** Papers that go into one .bib file, each with a key of its own: a second child2019 becomes
 * child2019b. A key someone chose is kept over one made from the details, and an earlier paper's
 * over a later one's, so adding a paper does not change the keys already cited. */
export function withUniqueKeys<T extends CitablePaper & { id: string; created_at: string }>(papers: T[]): T[] {
  const taken = new Set<string>();
  const keys = new Map<T, string>();
  const inOrder = [...papers].sort(
    (a, b) => Number(!a.cite_key?.trim()) - Number(!b.cite_key?.trim()) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  );
  for (const paper of inOrder) {
    const plain = citeKey(paper);
    let key = plain;
    // BibTeX takes keys that differ only in capitals for the same one.
    for (let n = 2; taken.has(key.toLowerCase()); n++) key = plain + (n <= 26 ? String.fromCharCode(96 + n) : `-${n}`);
    taken.add(key.toLowerCase());
    keys.set(paper, key);
  }
  return papers.map((paper) => ({ ...paper, cite_key: keys.get(paper)! }));
}

/** By the first author's name, family name first, then year, then title, as reference lists are. */
export function inListOrder<T extends CitablePaper>(papers: T[]): T[] {
  const name = (paper: T) => {
    const first = paper.authors[0] ? parseName(paper.authors[0]) : null;
    return first?.literal ?? (first ? `${first.family}, ${first.given ?? ""}` : paper.title);
  };
  return [...papers].sort(
    (a, b) => name(a).localeCompare(name(b)) || (a.year ?? 9999) - (b.year ?? 9999) || a.title.localeCompare(b.title),
  );
}

const CONFERENCE =
  /\b(neural information processing systems|proceedings|proc\.|conference|workshop|symposium|neurips|nips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|naacl|aaai|ijcai|kdd|sigir|sigmod|chi|www|interspeech|icassp|icra|iros|corl|usenix|osdi|sosp)\b/i;
const JOURNAL = /\b(journal|transactions|proceedings of the national academy|proc\. natl|proceedings of the ieee$|proceedings of the royal society)/i;

/** Whether a venue is a conference rather than a journal. */
export const isConference = (venue: string) => CONFERENCE.test(venue) && !JOURNAL.test(venue);

/** The kind of work: what was saved, or a guess from the venue for papers added before types. */
export function entryType(paper: CitablePaper): string {
  if (paper.entry_type) return paper.entry_type;
  if (paper.venue) return isConference(paper.venue) ? "paper-conference" : "article-journal";
  return "article";
}

export type CslItem = Record<string, unknown> & { id: string; type: string };

/** Where the work itself is, so that a citation can still be followed outside the app. */
export const workAddress = (paper: CitablePaper): string | null =>
  paper.doi ? `https://doi.org/${paper.doi}` : (paper.published_url ?? (paper.arxiv_id ? `https://arxiv.org/abs/${paper.arxiv_id}` : paper.source_url));

/** The paper as CSL-JSON, the data format every citation style reads. */
export function toCsl(paper: CitablePaper): CslItem {
  const type = entryType(paper);
  const item: CslItem = { id: citeKey(paper), type, title: paper.title.replace(/\s+/g, " ").trim() };
  if (paper.authors.length) item.author = paper.authors.map(parseName);
  if (paper.year) item.issued = { "date-parts": [[paper.year]] };
  if (paper.volume) item.volume = paper.volume;
  if (paper.issue) item.issue = paper.issue;
  if (paper.page_range) item.page = paper.page_range;
  if (paper.doi) item.DOI = paper.doi;
  const preprint = type === "article";
  if (preprint) {
    // A preprint is cited by its repository and number, as Zotero and arXiv themselves do.
    if (paper.arxiv_id) {
      item.publisher = "arXiv";
      item.number = `arXiv:${paper.arxiv_id}`;
    } else if (paper.venue || paper.publisher) item.publisher = paper.venue ?? paper.publisher;
  } else if (type === "thesis" || type === "report") {
    if (paper.venue ?? paper.publisher) item.publisher = paper.venue ?? paper.publisher;
  } else {
    if (paper.venue) item["container-title"] = paper.venue;
    if (paper.publisher) item.publisher = paper.publisher;
  }
  const url = paper.doi
    ? null // styles print the DOI themselves
    : paper.published_url && !preprint
      ? paper.published_url
      : paper.arxiv_id
        ? `https://arxiv.org/abs/${paper.arxiv_id}`
        : paper.source_url;
  if (url) item.URL = url;
  return item;
}

/** What a complete reference still needs, in the reader's words. Empty when nothing is missing. */
export function missingDetails(paper: CitablePaper): string[] {
  const missing: string[] = [];
  if (!paper.authors.length) missing.push("authors");
  if (!paper.year) missing.push("year");
  const type = entryType(paper);
  if (type === "article-journal" && !paper.venue) missing.push("journal");
  if (type === "paper-conference" && !paper.venue) missing.push("proceedings");
  if (type === "article" && !paper.arxiv_id && !paper.doi && !paper.source_url) missing.push("a DOI, arXiv ID or link");
  if (type === "article-journal" && paper.venue && !paper.volume && !paper.page_range && !paper.doi) missing.push("volume and pages");
  return missing;
}

export interface CiteStyle {
  id: string;
  label: string;
  /** Numbered styles cite as [1]; the number depends on the reader's own reference list. */
  numeric?: boolean;
}

export const STYLES: CiteStyle[] = [
  { id: "apa", label: "APA 7th" },
  { id: "ieee", label: "IEEE", numeric: true },
  { id: "chicago-author-date", label: "Chicago (author-date)" },
  { id: "modern-language-association", label: "MLA 9th" },
  { id: "harvard1", label: "Harvard" },
  { id: "nature", label: "Nature", numeric: true },
  { id: "vancouver", label: "Vancouver", numeric: true },
  { id: "acm-sig-proceedings", label: "ACM", numeric: true },
];

export interface LatexCommand {
  id: string;
  /** biblatex adds "p." itself; natbib and plain BibTeX take the words as written. */
  package: "natbib" | "biblatex" | "plain";
}

export const LATEX_COMMANDS: LatexCommand[] = [
  { id: "cite", package: "plain" },
  { id: "citep", package: "natbib" },
  { id: "citet", package: "natbib" },
  { id: "parencite", package: "biblatex" },
  { id: "textcite", package: "biblatex" },
  { id: "autocite", package: "biblatex" },
];

/** A page or a page range to cite, as it is printed on the pages themselves. */
export interface Locator {
  /** "3", "3-4" or "iv": what goes into the citation. */
  value: string;
  plural: boolean;
}

/** `\citep[p.~3]{vaswani2017attention}`; with biblatex commands, `\parencite[3]{…}`. */
export function latexCite(command: string, key: string, locator?: Locator | null): string {
  const known = LATEX_COMMANDS.find((c) => c.id === command) ?? LATEX_COMMANDS[0];
  if (!locator) return `\\${known.id}{${key}}`;
  const range = locator.value.replace(/\s*[-–]\s*/, "--");
  const note = known.package === "biblatex" ? range : `${locator.plural ? "pp." : "p."}~${range}`;
  return `\\${known.id}[${note}]{${key}}`;
}

export interface PageNumbering {
  /** The PDF's own page labels (pdf.js `getPageLabels`), when it has any. */
  labels?: string[] | null;
  /** The paper's pages in its journal or proceedings, e.g. "770-778". */
  pageRange?: string | null;
  pageCount: number;
}

/**
 * The number printed on a PDF page. A journal article that runs from page 770 to 778 is cited by
 * those numbers, not by "page 3 of the file". Taken from the PDF's page labels when it has real
 * ones, or counted from the paper's page range when the file has exactly that many pages (so an
 * arXiv copy with its own layout keeps its own numbers). `printed` says whether one was found.
 */
export function printedPage(pdfPage: number, numbering: PageNumbering): { label: string; printed: boolean } {
  const fallback = { label: String(pdfPage), printed: false };
  const label = numbering.labels?.[pdfPage - 1]?.trim();
  const plain = numbering.labels?.every((l, index) => l === String(index + 1));
  if (label && !plain && /^[0-9ivxlcdm]+$/i.test(label)) return { label, printed: true };
  const range = /^\s*(\d+)\s*[-–—]+\s*(\d+)\s*$/.exec(numbering.pageRange ?? "");
  if (range) {
    const [first, last] = [Number(range[1]), Number(range[2])];
    if (first > 1 && last - first + 1 === numbering.pageCount) return { label: String(first + pdfPage - 1), printed: true };
  }
  return fallback;
}

/** The pages a selection covers, as a locator: one page, or a range from first to last. */
export function pageLocator(pdfPages: number[], numbering: PageNumbering): Locator & { printed: boolean } {
  const sorted = [...new Set(pdfPages)].sort((a, b) => a - b);
  const first = printedPage(sorted[0] ?? 1, numbering);
  const last = printedPage(sorted.at(-1) ?? 1, numbering);
  if (first.label === last.label) return { value: first.label, plural: false, printed: first.printed };
  return { value: `${first.label}-${last.label}`, plural: true, printed: first.printed };
}

/** A quotation with its citation: “text” (Vaswani et al., 2017, p. 3). */
export function quoteWithCitation(quote: string, citation: string): string {
  const text = quote.replace(/\s+/g, " ").trim().replace(/^["“”]+|["“”]+$/g, "");
  return `“${text}” ${citation}`;
}
