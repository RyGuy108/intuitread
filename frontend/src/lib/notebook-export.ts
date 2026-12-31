/** A notebook as Markdown, as rich text for Google Docs and Word, and as plain text. */
import type { JSONContent } from "@tiptap/core";

import { signature, textOf, workFor, type FormattedCitations, type Works } from "./notebook-citations";
import { plainCitation, type CitationAttrs, type FigureAttrs, type PassageAttrs } from "./notebook-schema";

export interface NotebookExport {
  title: string;
  doc: JSONContent;
  cites: FormattedCitations;
  works: Works;
  /** The pictures of its figures, by `figureKey`. */
  pictures: ReadonlyMap<string, { src: string; width: number; height: number }>;
}

export const figureKey = ({ paperId, page, cut }: Pick<FigureAttrs, "paperId" | "page" | "cut">) => JSON.stringify([paperId, page, cut]);

type AnyCited = Pick<CitationAttrs, "paperId" | "sourceId" | "work" | "page"> & Partial<CitationAttrs>;

export const passageCite = (attrs: PassageAttrs): AnyCited => ({ ...attrs, sourceId: null });
export const figureCite = (attrs: FigureAttrs): AnyCited => ({ paperId: attrs.paperId, sourceId: null, page: attrs.page, work: attrs.work, object: null });

export function citedHtml({ cites, works }: Pick<NotebookExport, "cites" | "works">, cited: AnyCited): string {
  return cites.inText.get(signature(cited)) ?? escapeHtml(plainCitation({ work: workFor(cited, works), page: cited.page }));
}

/** The work's own address, so that a citation can still be followed outside the app. */
export function addressOf({ works }: Pick<NotebookExport, "works">, cited: AnyCited): string | null {
  const work = workFor(cited, works);
  if (!work) return null;
  return work.doi ? `https://doi.org/${work.doi}` : work.arxiv_id ? `https://arxiv.org/abs/${work.arxiv_id}` : (work.published_url ?? work.source_url);
}

export const captionOf = ({ label, caption }: FigureAttrs): string => (caption.toLowerCase().startsWith(label.toLowerCase()) ? caption : [label, caption].filter(Boolean).join(": "));

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const children = (node: JSONContent) => node.content ?? [];

// Markdown ------------------------------------------------------------------

/** Characters that Markdown would take for marks. */
const plain = (text: string) => text.replace(/([\\`*_<>$]|\[(?=\[)|\](?=\())/g, "\\$1").replace(/^(\s*)([#+-]|\d+\.)(?=\s)/, "$1\\$2");

export function toMarkdown(source: NotebookExport): string {
  const line = (node: JSONContent): string =>
    children(node)
      .map((child) => {
        if (child.type === "text") return marked(child);
        if (child.type === "citation") return cite(child.attrs as CitationAttrs);
        if (child.type === "inlineMath") return `$${child.attrs?.latex as string}$`;
        if (child.type === "hardBreak") return "  \n";
        return line(child);
      })
      .join("");
  const cite = (cited: AnyCited) => plain(textOf(citedHtml(source, cited)));
  const block = (node: JSONContent): string => {
    switch (node.type) {
      case "heading":
        return `${"#".repeat(Number(node.attrs?.level ?? 1) + 1)} ${line(node)}`;
      case "blockquote":
        return prefixed(blocks(children(node)), "> ");
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return `> ${plain(attrs.quote)} ${cite(passageCite(attrs))}`;
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        return `*${plain(captionOf(attrs) || `Page ${attrs.page}`)}* ${cite(figureCite(attrs))}`;
      }
      case "bulletList":
        return children(node).map((item) => listItem(item, "- ")).join("\n");
      case "orderedList":
        return children(node).map((item, index) => listItem(item, `${Number(node.attrs?.start ?? 1) + index}. `)).join("\n");
      case "codeBlock":
        return `\`\`\`${(node.attrs?.language as string) ?? ""}\n${children(node).map((child) => child.text ?? "").join("")}\n\`\`\``;
      case "blockMath":
        return `$$\n${node.attrs?.latex as string}\n$$`;
      case "horizontalRule":
        return "---";
      case "table":
        return table(node);
      default:
        return line(node);
    }
  };
  const blocks = (nodes: JSONContent[]) => nodes.map(block).filter((text) => text.trim()).join("\n\n");
  const listItem = (item: JSONContent, mark: string) => {
    const text = blocks(children(item)).replace(/\n\n(?=\s*(?:- |\d+\. ))/g, "\n");
    return mark + text.replace(/\n(?!\n)/g, `\n${" ".repeat(mark.length)}`);
  };
  const table = (node: JSONContent) => {
    const rows = children(node).map((row) => children(row).map((cell) => children(cell).map(line).join(" ").replace(/\|/g, "\\|") || " "));
    if (!rows.length) return "";
    const [head, ...rest] = rows.map((cells) => `| ${cells.join(" | ")} |`);
    return [head, `|${rows[0].map(() => " --- |").join("")}`, ...rest].join("\n");
  };
  const references = source.cites.references.map(({ label, text }) => (label ? `${label} ${text}` : text));
  return `${[`# ${plain(source.title)}`, blocks(children(source.doc)), references.length ? `## References\n\n${references.map(plain).join("\n\n")}` : ""].filter(Boolean).join("\n\n")}\n`;
}

const prefixed = (text: string, mark: string) => text.split("\n").map((each) => (mark + each).trimEnd()).join("\n");

function marked({ text = "", marks = [] }: JSONContent): string {
  const names = new Set(marks.map((mark) => mark.type));
  if (names.has("code")) return `\`${text}\``;
  // Marks hug the words: "**bold **" is not bold.
  const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  if (!words) return text;
  let out = plain(words);
  if (names.has("bold")) out = `**${out}**`;
  if (names.has("italic")) out = `*${out}*`;
  if (names.has("strike")) out = `~~${out}~~`;
  const href = marks.find((mark) => mark.type === "link")?.attrs?.href as string | undefined;
  return before + (href ? `[${out}](${href})` : out) + after;
}

// Rich text -----------------------------------------------------------------

const MARKS: Record<string, string> = { bold: "strong", italic: "em", strike: "s", code: "code", underline: "u" };

export function toHtml(source: NotebookExport): string {
  const inner = (node: JSONContent): string => children(node).map(html).join("");
  const cite = (cited: AnyCited) => {
    const address = addressOf(source, cited);
    const words = citedHtml(source, cited);
    return address ? `<a href="${escapeHtml(address)}">${words}</a>` : words;
  };
  const html = (node: JSONContent): string => {
    switch (node.type) {
      case "text":
        return (node.marks ?? []).reduce((words, mark) => {
          if (mark.type === "link") return `<a href="${escapeHtml(String(mark.attrs?.href ?? ""))}">${words}</a>`;
          const tag = MARKS[mark.type];
          return tag ? `<${tag}>${words}</${tag}>` : words;
        }, escapeHtml(node.text ?? ""));
      case "citation":
        return cite(node.attrs as CitationAttrs);
      case "inlineMath":
        return `<i>${escapeHtml(node.attrs?.latex as string)}</i>`;
      case "blockMath":
        return `<p style="text-align:center"><i>${escapeHtml(node.attrs?.latex as string)}</i></p>`;
      case "hardBreak":
        return "<br>";
      case "heading": {
        const level = Number(node.attrs?.level ?? 1) + 1;
        return `<h${level}>${inner(node)}</h${level}>`;
      }
      case "blockquote":
        return `<blockquote style="margin-left:36pt">${inner(node)}</blockquote>`;
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return `<blockquote style="margin-left:36pt"><p>${escapeHtml(attrs.quote)} ${cite(passageCite(attrs))}</p></blockquote>`;
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        const picture = source.pictures.get(figureKey(attrs));
        const image = picture ? `<p><img src="${picture.src}" width="${Math.min(600, Math.round(picture.width * 1.35))}"></p>` : "";
        return `${image}<p><i>${escapeHtml(captionOf(attrs))}</i> ${cite(figureCite(attrs))}</p>`;
      }
      case "bulletList":
        return `<ul>${inner(node)}</ul>`;
      case "orderedList":
        return `<ol start="${Number(node.attrs?.start ?? 1)}">${inner(node)}</ol>`;
      case "listItem":
        return `<li>${inner(node)}</li>`;
      case "codeBlock":
        return `<pre>${inner(node)}</pre>`;
      case "horizontalRule":
        return "<hr>";
      case "table":
        return `<table border="1" style="border-collapse:collapse">${inner(node)}</table>`;
      case "tableRow":
        return `<tr>${inner(node)}</tr>`;
      case "tableHeader":
        return `<th>${inner(node)}</th>`;
      case "tableCell":
        return `<td>${inner(node)}</td>`;
      default:
        return `<p>${inner(node)}</p>`;
    }
  };
  const references = source.cites.references.map(({ label, html }) => `<p>${label ? `${escapeHtml(label)} ` : ""}${html}</p>`).join("");
  return `${source.title ? `<h1>${escapeHtml(source.title)}</h1>` : ""}${children(source.doc).map(html).join("")}${references ? `<h2>References</h2>${references}` : ""}`;
}
