/** A notebook as Markdown, as rich text for Google Docs and Word, and as plain text. */
import type { JSONContent } from "@tiptap/core";

import { workAddress } from "./citation";
import { captionOf, escapeHtml, quoted } from "./copy";
import { signature, textOf, workFor, type FormattedCitations, type Works } from "./notebook-citations";
import { alignOf, contentsOf, INKS, indentOf, isWrapped, MARKERS, namedAuthors, numbersOfSections, pageOf, standOf, wrappedSize } from "./notebook-format";
import { abbreviationsIn, listOf, LISTS, paragraphsOf, type ListOf } from "./notebook-lists";
import { numberedCaption, numbersOf, type Counts, type Numbers } from "./notebook-numbers";
import { statementHead, statementOf } from "./notebook-statements";
import { eachNode, plainCitation, type CitationAttrs, type FigureAttrs, type ImageAttrs, type PassageAttrs } from "./notebook-schema";

export interface NotebookExport {
  title: string;
  doc: JSONContent;
  cites: FormattedCitations;
  works: Works;
  /** Its pictures, by `figureKey` and `imageKey`: PNG or JPEG, as every format takes those. */
  pictures: ReadonlyMap<string, { src: string; width: number; height: number }>;
  /** Its figures, tables and equations have numbers, going on `from` those before a part of it. */
  numbered?: boolean;
  from?: Counts;
}

export const figureKey = ({ paperId, page, cut }: Pick<FigureAttrs, "paperId" | "page" | "cut">) => JSON.stringify([paperId, page, cut]);
export const imageKey = ({ imageId }: Pick<ImageAttrs, "imageId">) => `own:${imageId}`;

/** A PDF's points are shown a little larger, as in the notebook. */
export const FIGURE_SCALE = 1.35;
/** How wide a picture is, where the writing is `widest`: the size it was given, or its own if that fits. */
export const pictureWidth = (size: number | null | undefined, own: number, widest: number) => Math.round(size ? (widest * size) / 100 : Math.min(widest, own));

/** The size of a picture, which is never left open beside words. */
export const drawnSize = ({ attrs }: JSONContent): number | null => (isWrapped(standOf(attrs?.stand)) ? wrappedSize(attrs?.size as number | null) : ((attrs?.size as number | null) ?? null));

/** What the writer called a table, if anything. */
const inOneLine = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();
export const footnoteText = (footnote: JSONContent) => inOneLine(footnote.attrs?.text);
export const refLabel = (ref: JSONContent) => String(ref.attrs?.label ?? "");

export const tableCaption = (table: JSONContent) => String(table.attrs?.caption ?? "").trim();

export interface ListedRow {
  /** "1.1", "Figure 2" or "RCT". */
  label: string | null;
  text: string;
  depth: number;
}
/** What a list in the notebook has: its headings, figures, tables or abbreviations. */
export function listed(source: NotebookExport, node: JSONContent, { items }: Pick<Numbers, "items">): { title: string; of: ListOf; rows: ListedRow[] } {
  const of = listOf(node.attrs?.of);
  const title = LISTS[of];
  if (of === "headings") return { title, of, rows: contentsOf(source.doc).map(({ number, ...rest }) => ({ label: number, ...rest })) };
  if (of === "abbreviations") return { title, of, rows: abbreviationsIn(paragraphsOf(source.doc)).map(({ short, long }) => ({ label: short, text: long, depth: 0 })) };
  const rows: ListedRow[] = [];
  const walk = (each: JSONContent) => {
    const isTable = each.type === "table" || (each.type === "figure" && /^table\b/i.test(String(each.attrs?.label ?? "")));
    if (isTable || each.type === "figure" || each.type === "image") {
      if (isTable === (of === "tables")) rows.push({ label: items.get(each)?.label ?? null, text: each.type === "figure" ? captionOf(each.attrs as FigureAttrs) : String(each.attrs?.caption ?? "").trim(), depth: 0 });
      return;
    }
    each.content?.forEach(walk);
  };
  walk(source.doc);
  return { title, of, rows: rows.filter(({ label, text }) => label || text) };
}

type AnyCited = Pick<CitationAttrs, "paperId" | "sourceId" | "work" | "page"> & Partial<CitationAttrs>;

export const passageCite = (attrs: PassageAttrs): AnyCited => ({ ...attrs, sourceId: null });
export const figureCite = (attrs: FigureAttrs): AnyCited => ({ paperId: attrs.paperId, sourceId: null, page: attrs.page, work: attrs.work, object: null });

export function citedHtml({ cites, works }: Pick<NotebookExport, "cites" | "works">, cited: AnyCited): string {
  return cites.inText.get(signature(cited)) ?? escapeHtml(plainCitation({ work: workFor(cited, works), page: cited.page }));
}

/** The work's own address, so that a citation can still be followed outside the app. */
export function addressOf({ works }: Pick<NotebookExport, "works">, cited: AnyCited): string | null {
  const work = workFor(cited, works);
  return work && workAddress(work);
}


/** The places of a table. A cell that reaches over others has all of their places: `across` and
 * `down` tell how far from its own. */
export function tableGrid(table: JSONContent): Array<Array<{ cell: JSONContent; across: number; down: number } | undefined>> {
  const rows = children(table);
  const grid: ReturnType<typeof tableGrid> = rows.map(() => []);
  rows.forEach((row, y) => {
    let x = 0;
    for (const cell of children(row)) {
      while (grid[y][x]) x += 1;
      for (let down = 0; down < Number(cell.attrs?.rowspan ?? 1) && y + down < rows.length; down += 1)
        for (let across = 0; across < Number(cell.attrs?.colspan ?? 1); across += 1) grid[y + down][x + across] = { cell, across, down };
    }
  });
  return grid;
}

/** The pictures of a document as files in a folder, by `figureKey`. Two crops can share a label. */
export function figureFiles({ doc, pictures }: Pick<NotebookExport, "doc" | "pictures">, folder: string): Map<string, { path: string; src: string }> {
  const files = new Map<string, { path: string; src: string }>();
  const taken = new Set<string>();
  for (const { type, attrs } of eachNode(doc)) {
    if (type !== "figure" && type !== "image") continue;
    const figure = attrs as FigureAttrs;
    const key = type === "image" ? imageKey(attrs as ImageAttrs) : figureKey(figure);
    const picture = pictures.get(key);
    if (!picture || files.has(key)) continue;
    const name = type === "image" ? "picture" : figure.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `page-${figure.page}`;
    let unique = name;
    for (let n = 2; taken.has(unique); n += 1) unique = `${name}-${n}`;
    taken.add(unique);
    files.set(key, { path: `${folder}/${unique}.${picture.src.startsWith("data:image/jpeg") ? "jpg" : "png"}`, src: picture.src });
  }
  return files;
}

const children = (node: JSONContent) => node.content ?? [];

// Markdown ------------------------------------------------------------------

/** Characters that Markdown would take for marks. */
const plain = (text: string) => text.replace(/([\\`*_<>$~]|\[(?=\[)|\](?=\())/g, "\\$1").replace(/^(\s*)([#+-]|\d+\.)(?=\s)/, "$1\\$2");

interface MarkdownOptions {
  /** Link each citation to its work. Left out where the text is read or pasted without them. */
  links?: boolean;
  /** Where the pictures are, by `figureKey` and `imageKey`. */
  images?: ReadonlyMap<string, { path: string }>;
}

export function toMarkdown(source: NotebookExport, { links = false, images }: MarkdownOptions = {}): string {
  const { items, footnotes } = numbersOf(source);
  const sections = numbersOfSections(source.doc);
  const authors = namedAuthors(pageOf(source.doc.attrs?.page));
  const line = (node: JSONContent): string =>
    children(node)
      .map((child) => {
        if (child.type === "text") return marked(child);
        if (child.type === "citation") return cite(child.attrs as CitationAttrs);
        if (child.type === "inlineMath") return `$${child.attrs?.latex as string}$`;
        if (child.type === "hardBreak") return "  \n";
        if (child.type === "ownRef") return plain(refLabel(child));
        if (child.type === "footnote") return `[^${footnotes.get(child)}]`;
        return line(child);
      })
      .join("");
  const cite = (cited: AnyCited) => {
    const words = plain(textOf(citedHtml(source, cited)));
    const address = links && words && addressOf(source, cited);
    // Brackets of a numbered citation are escaped, or Obsidian would read [[1]] as a link to a note.
    return address ? `[${words.replace(/\\?([[\]])/g, "\\$1")}](${markdownAddress(address)})` : words;
  };
  const block = (node: JSONContent): string => {
    switch (node.type) {
      case "heading":
        return `${"#".repeat(Number(node.attrs?.level ?? 1) + 1)} ${sections.has(node) ? `${sections.get(node)} ` : ""}${line(node)}`;
      case "blockquote":
        return prefixed(blocks(children(node)), "> ");
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return `> ${plain(quoted(attrs.quote))} ${cite(passageCite(attrs))}`;
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        const picture = images?.get(figureKey(attrs));
        const image = picture ? `![${pictureName(attrs.label || `Page ${attrs.page}`)}](${picture.path})\n\n` : "";
        return `${image}*${plain(numberedCaption(items.get(node), captionOf(attrs)) || `Page ${attrs.page}`)}* ${cite(figureCite(attrs))}`;
      }
      case "image": {
        const attrs = node.attrs as ImageAttrs;
        const picture = images?.get(imageKey(attrs));
        const caption = numberedCaption(items.get(node), attrs.caption.trim());
        return [picture && `![${pictureName(attrs.alt || attrs.caption)}](${picture.path})`, caption && `*${plain(caption)}*`].filter(Boolean).join("\n\n");
      }
      case "bulletList":
        return children(node).map((item) => listItem(item, "- ")).join("\n");
      case "taskList":
        return children(node).map((item) => listItem(item, "- ", item.attrs?.checked ? "[x] " : "[ ] ")).join("\n");
      case "pageBreak":
        return "";
      case "contents":
        {
          const { title, of, rows } = listed(source, node, { items });
          const list = rows.map(({ label, text, depth }) => `${"  ".repeat(depth)}- ${plain([label, text].filter(Boolean).join(of === "headings" ? " " : ": "))}`).join("\n");
          return of === "headings" || !list ? list : `**${title}**\n\n${list}`;
        }
      case "statement": {
        const head = `**${plain(statementHead(node, items.get(node)?.label))}**`;
        const [first, ...rest] = children(node);
        return [first?.type === "paragraph" ? `${head} ${line(first)}`.trim() : [head, first && block(first)].filter(Boolean).join("\n\n"), blocks(rest)].filter(Boolean).join("\n\n");
      }
      case "orderedList":
        return children(node).map((item, index) => listItem(item, `${Number(node.attrs?.start ?? 1) + index}. `)).join("\n");
      case "codeBlock":
        return `\`\`\`${(node.attrs?.language as string) ?? ""}\n${children(node).map((child) => child.text ?? "").join("")}\n\`\`\``;
      case "blockMath":
        return `$$\n${String(node.attrs?.latex ?? "").trim().replace(/\n\s*\n/g, "\n")}\n$$${items.has(node) ? `\n\n(${items.get(node)!.number})` : ""}`;
      case "horizontalRule":
        return "---";
      case "table": {
        const caption = numberedCaption(items.get(node), tableCaption(node));
        return [caption && `*${plain(caption)}*`, table(node)].filter(Boolean).join("\n\n");
      }
      default:
        return line(node);
    }
  };
  const blocks = (nodes: JSONContent[]) => nodes.map(block).filter((text) => text.trim()).join("\n\n");
  const listItem = (item: JSONContent, mark: string, box = "") => {
    const text = blocks(children(item)).replace(/\n\n(?=\s*(?:- |\d+\. ))/g, "\n");
    return mark + box + text.replace(/\n(?!\n)/g, `\n${" ".repeat(mark.length)}`);
  };
  /** A row is one line, so what is in a cell is too. */
  const inCell = (node: JSONContent): string => {
    if (node.type === "blockMath") return `$${String(node.attrs?.latex ?? "").replace(/\s+/g, " ").trim()}$`;
    if (!/^(?:passage|figure|image|bulletList|orderedList|taskList)$/.test(node.type ?? "")) return line(node);
    return block(node).replace(/^> /gm, "").replace(/\s*\n\s*/g, " ");
  };
  const table = (node: JSONContent) => {
    const grid = tableGrid(node);
    const columns = Math.max(0, ...grid.map((row) => row.length));
    if (!columns) return "";
    const words = (cell: JSONContent) => children(cell).map(inCell).join(" ").replace(/\|/g, "\\|") || " ";
    const [head, ...rest] = grid.map((row) => {
      const places = Array.from({ length: columns }, (_, index) => row[index]);
      return `| ${places.map((place) => (place && !place.across && !place.down ? words(place.cell) : " ")).join(" | ")} |`;
    });
    return [head, `|${" --- |".repeat(columns)}`, ...rest].join("\n");
  };
  const references = source.cites.references.map(({ label, text }) => (label ? `${label} ${text}` : text));
  return `${[source.title && `# ${plain(source.title)}`, source.title && plain(authors), blocks(children(source.doc)), [...footnotes].map(([node, number]) => `[^${number}]: ${plain(footnoteText(node))}`).join("\n"), references.length ? `## References\n\n${references.map(plain).join("\n\n")}` : ""].filter(Boolean).join("\n\n")}\n`;
}

const pictureName = (words: string) => words.replace(/[[\]\s]+/g, " ").trim();
const markdownAddress = (address: string) => address.replace(/[()<>\s]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);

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
  // Markdown has no marks for these, and its readers take the HTML.
  if (names.has("superscript")) out = `<sup>${out}</sup>`;
  if (names.has("subscript")) out = `<sub>${out}</sub>`;
  const href = marks.find((mark) => mark.type === "link")?.attrs?.href as string | undefined;
  return before + (href ? `[${out}](${href})` : out) + after;
}

// Rich text -----------------------------------------------------------------

const spans = ({ attrs }: JSONContent) =>
  ["colspan", "rowspan"].map((name) => (Number(attrs?.[name] ?? 1) > 1 ? ` ${name}="${Number(attrs?.[name])}"` : "")).join("");

/** How a line stands, as other editors read it. */
const lineStyle = ({ attrs }: JSONContent): string => {
  const style = [alignOf(attrs?.align) && `text-align:${alignOf(attrs?.align)}`, indentOf(attrs?.indent) && `margin-left:${indentOf(attrs?.indent) * 36}pt`].filter(Boolean).join(";");
  return style && ` style="${style}"`;
};
/** Where a picture stands, and for one with words beside it how wide it is. */
const figureStyle = ({ attrs }: JSONContent): string => {
  const stand = standOf(attrs?.stand);
  if (!stand) return ' style="margin:0"';
  if (!isWrapped(stand)) return ` data-stand="${stand}" style="margin:0;text-align:${stand}"`;
  return ` data-stand="${stand}" style="margin:0;float:${stand === "wrapLeft" ? "left" : "right"};width:${wrappedSize(attrs?.size as number | null)}%"`;
};
/** Columns whose widths the writer set. */
const columns = (table: JSONContent): string => {
  const widths = columnWidths(table);
  return widths ? `<colgroup>${widths.map((share) => `<col style="width:${(share * 100).toFixed(1)}%">`).join("")}</colgroup>` : "";
};
/** The share of the table that each column takes, or null where they were left as they are. */
export function columnWidths(table: JSONContent): number[] | null {
  const held = children(children(table)[0] ?? {}).flatMap(({ attrs }) => Array.from({ length: Number(attrs?.colspan ?? 1) }, (_, index) => Number((attrs?.colwidth as number[] | null)?.[index] ?? 0)));
  const known = held.filter((width) => width > 0);
  if (!known.length) return null;
  // Those without one are as wide as the others are on the whole.
  const usual = known.reduce((sum, width) => sum + width, 0) / known.length;
  const all = held.map((width) => width || usual);
  const total = all.reduce((sum, width) => sum + width, 0);
  return all.map((width) => width / total);
}

const MARKS: Record<string, string> = { bold: "strong", italic: "em", strike: "s", code: "code", underline: "u", superscript: "sup", subscript: "sub" };
/** The width of the writing on a page of Google Docs or Word, in pixels. */
const PAGE = 600;

/** `math` writes an equation as HTML. Without it its LaTeX is shown, as other editors can't draw it. */
export function toHtml(source: NotebookExport, math?: (latex: string, display: boolean) => string): string {
  const { items, footnotes } = numbersOf(source);
  const sections = numbersOfSections(source.doc);
  const authors = namedAuthors(pageOf(source.doc.attrs?.page));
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
          const name = String(mark.attrs?.name ?? "");
          if (mark.type === "ink") return Object.hasOwn(INKS, name) ? `<span style="color:#${INKS[name].paper}">${words}</span>` : words;
          if (mark.type === "marker") return Object.hasOwn(MARKERS, name) ? `<span style="background-color:#${MARKERS[name].paper}">${words}</span>` : words;
          const tag = MARKS[mark.type];
          return tag ? `<${tag}>${words}</${tag}>` : words;
        }, escapeHtml(node.text ?? ""));
      case "citation":
        return cite(node.attrs as CitationAttrs);
      case "inlineMath":
        return math?.(node.attrs?.latex as string, false) ?? `<i>${escapeHtml(node.attrs?.latex as string)}</i>`;
      case "blockMath": {
        const number = items.has(node) ? `(${items.get(node)!.number})` : "";
        const drawn = math?.(node.attrs?.latex as string, true);
        if (drawn) return number ? `<div class="numbered">${drawn}<span>${number}</span></div>` : drawn;
        return `<p style="text-align:center"><i>${escapeHtml(node.attrs?.latex as string)}</i>${number && ` ${number}`}</p>`;
      }
      case "ownRef":
        return escapeHtml(refLabel(node));
      case "footnote":
        return `<sup>${footnotes.get(node)}</sup>`;
      case "hardBreak":
        return "<br>";
      case "heading": {
        const level = Number(node.attrs?.level ?? 1) + 1;
        return `<h${level}${lineStyle(node)}>${sections.has(node) ? `${sections.get(node)}&ensp;` : ""}${inner(node)}</h${level}>`;
      }
      case "blockquote":
        return `<blockquote style="margin-left:36pt">${inner(node)}</blockquote>`;
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return `<blockquote style="margin-left:36pt"><p>${escapeHtml(quoted(attrs.quote))} ${cite(passageCite(attrs))}</p></blockquote>`;
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        const picture = source.pictures.get(figureKey(attrs));
        const image = picture ? `<p><img src="${picture.src}" width="${pictureWidth(drawnSize(node), picture.width * FIGURE_SCALE, PAGE)}"></p>` : "";
        return `<figure${figureStyle(node)}>${image}<p><i>${escapeHtml(numberedCaption(items.get(node), captionOf(attrs)))}</i> ${cite(figureCite(attrs))}</p></figure>`;
      }
      case "image": {
        const attrs = node.attrs as ImageAttrs;
        const picture = source.pictures.get(imageKey(attrs));
        const image = picture ? `<p><img src="${picture.src}" alt="${escapeHtml(attrs.alt)}" width="${pictureWidth(drawnSize(node), picture.width, PAGE)}"></p>` : "";
        const words = numberedCaption(items.get(node), attrs.caption.trim());
        const caption = words ? `<p><i>${escapeHtml(words)}</i></p>` : "";
        return image || caption ? `<figure${figureStyle(node)}>${image}${caption}</figure>` : "";
      }
      case "bulletList":
        return `<ul>${inner(node)}</ul>`;
      case "orderedList":
        return `<ol start="${Number(node.attrs?.start ?? 1)}">${inner(node)}</ol>`;
      case "taskList":
        return `<ul style="list-style:none;padding-left:0">${inner(node)}</ul>`;
      case "taskItem": {
        const [first, ...rest] = children(node);
        return `<li><p>${node.attrs?.checked ? "☑" : "☐"} ${first ? inner(first) : ""}</p>${rest.map(html).join("")}</li>`;
      }
      case "pageBreak":
        return '<div style="break-after:page;page-break-after:always"></div>';
      case "contents":
        {
          const { title, of, rows } = listed(source, node, { items });
          return `<div class="contents">${of === "headings" ? "" : `<p><b>${title}</b></p>`}${rows.map(({ label, text, depth }) => `<p style="margin-left:${depth * 18}pt">${label ? `${escapeHtml(label)}&ensp;` : ""}${escapeHtml(text)}</p>`).join("")}</div>`;
        }
      case "statement": {
        const head = `<b>${escapeHtml(statementHead(node, items.get(node)?.label))}</b>`;
        const [first, ...rest] = children(node);
        const proof = statementOf(node.attrs?.kind) === "Proof";
        return `<div class="statement">${first?.type === "paragraph" ? `<p${lineStyle(first)}>${head} ${inner(first)}${proof && !rest.length ? " □" : ""}</p>` : `<p>${head}</p>${first ? html(first) : ""}`}${rest.map(html).join("")}${proof && (rest.length || first?.type !== "paragraph") ? '<p style="text-align:right">□</p>' : ""}</div>`;
      }
      case "listItem":
        return `<li>${inner(node)}</li>`;
      case "codeBlock":
        return `<pre>${inner(node)}</pre>`;
      case "horizontalRule":
        return "<hr>";
      case "table": {
        // A paragraph of its own, as other editors drop a <caption>.
        const caption = numberedCaption(items.get(node), tableCaption(node));
        return `${caption ? `<p class="tableCaption"><i>${escapeHtml(caption)}</i></p>` : ""}<table border="1" style="border-collapse:collapse">${columns(node)}${inner(node)}</table>`;
      }
      case "tableRow":
        return `<tr>${inner(node)}</tr>`;
      case "tableHeader":
        return `<th${spans(node)}>${inner(node)}</th>`;
      case "tableCell":
        return `<td${spans(node)}>${inner(node)}</td>`;
      default:
        return `<p${lineStyle(node)}>${inner(node)}</p>`;
    }
  };
  const notes = [...footnotes].map(([node, number]) => `<p class="footnote"><sup>${number}</sup> ${escapeHtml(footnoteText(node))}</p>`).join("");
  const references = source.cites.references.map(({ label, html }) => `<p>${label ? `${escapeHtml(label)} ` : ""}${html}</p>`).join("");
  return `${source.title ? `<h1>${escapeHtml(source.title)}</h1>${authors.trim() ? `<p class="authors">${escapeHtml(authors.trim()).replace(/\n/g, "<br>")}</p>` : ""}` : ""}${children(source.doc).map(html).join("")}${notes ? `<hr>${notes}` : ""}${references ? `<h2>References</h2>${references}` : ""}`;
}
