/** Citations for the Overview tab: BibTeX for LaTeX users, APA for everyone else. */

export interface CitablePaper {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  source_url: string | null;
}

function surname(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts.at(-1) ?? name;
}

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, -1)
    .map((part) => `${part[0]?.toUpperCase()}.`)
    .join(" ");
}

/** "vaswani2017attention": first author's surname, year, first real word of the title. */
export function citeKey(paper: CitablePaper): string {
  const ascii = (text: string) => text.normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  const author = paper.authors[0] ? ascii(surname(paper.authors[0])) : "unknown";
  const skip = new Set(["a", "an", "the", "on", "of", "towards", "toward"]);
  const word = paper.title.split(/\s+/).map(ascii).find((w) => w && !skip.has(w)) ?? "paper";
  return `${author}${paper.year ?? ""}${word}`;
}

const CONFERENCE =
  /\b(proceedings|proc\.|conference|workshop|symposium|neurips|nips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|naacl|aaai|ijcai|kdd|sigir|sigmod|chi|www|interspeech|icassp|icra|iros|corl|usenix|osdi|sosp)\b/i;
const JOURNAL = /\b(journal|transactions|proceedings of the national academy|proc\. natl|proceedings of the ieee$|proceedings of the royal society)/i;

/** Whether a venue is a conference (@inproceedings) rather than a journal (@article). */
export const isConference = (venue: string) => CONFERENCE.test(venue) && !JOURNAL.test(venue);

const escapeBib = (text: string) => text.replace(/([{}&%$#_])/g, "\\$1");

export function bibtex(paper: CitablePaper): string {
  const fields: Array<[string, string]> = [["title", `{${escapeBib(paper.title)}}`]];
  if (paper.authors.length) fields.push(["author", paper.authors.map(escapeBib).join(" and ")]);
  if (paper.year) fields.push(["year", String(paper.year)]);
  const isArxiv = !!paper.arxiv_id && !paper.venue;
  const conference = !!paper.venue && isConference(paper.venue);
  if (paper.venue) fields.push([conference ? "booktitle" : "journal", escapeBib(paper.venue)]);
  if (isArxiv) {
    fields.push(["eprint", paper.arxiv_id!], ["archivePrefix", "arXiv"]);
  }
  if (paper.doi) fields.push(["doi", paper.doi]);
  const url = paper.doi
    ? `https://doi.org/${paper.doi}`
    : paper.arxiv_id
      ? `https://arxiv.org/abs/${paper.arxiv_id}`
      : paper.source_url;
  if (url) fields.push(["url", url]);
  const kind = conference ? "inproceedings" : "article";
  const body = fields.map(([key, value]) => `  ${key} = {${value}}`).join(",\n");
  return `@${kind}{${citeKey(paper)},\n${body}\n}`;
}

export function apa(paper: CitablePaper): string {
  const names = paper.authors.map((name) => {
    const first = initials(name);
    return first ? `${surname(name)}, ${first}` : surname(name);
  });
  let authors = "";
  if (names.length === 1) authors = names[0];
  else if (names.length === 2) authors = `${names[0]}, & ${names[1]}`;
  else if (names.length > 2 && names.length <= 20) authors = `${names.slice(0, -1).join(", ")}, & ${names.at(-1)}`;
  else if (names.length > 20) authors = `${names.slice(0, 19).join(", ")}, … ${names.at(-1)}`;
  const year = `(${paper.year ?? "n.d."})`;
  const title = paper.title.replace(/\.$/, "");
  const venue = paper.venue ? ` ${paper.venue}.` : paper.arxiv_id ? ` arXiv preprint arXiv:${paper.arxiv_id}.` : "";
  const link = paper.doi
    ? ` https://doi.org/${paper.doi}`
    : paper.arxiv_id
      ? ` https://arxiv.org/abs/${paper.arxiv_id}`
      : "";
  return `${authors ? `${authors} ` : ""}${year}. ${title}.${venue}${link}`.trim();
}
