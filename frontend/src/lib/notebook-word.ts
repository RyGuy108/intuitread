/** A notebook as a Word document. The library is large, so this file is loaded when it is asked for. */
import type { JSONContent } from "@tiptap/core";
import {
  AlignmentType,
  Bookmark,
  DeletedTextRun,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  Header,
  HeadingLevel,
  ImageRun,
  ImportedXmlComponent,
  InsertedTextRun,
  LevelFormat,
  LineNumberRestartFormat,
  LineRuleType,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  RelativeHorizontalPosition,
  ShadingType,
  TableAnchorType,
  TableBorders,
  SimpleField,
  Tab,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  WidthType,
  type IRunOptions,
  type ParagraphChild,
} from "docx";

import { latexToOmml } from "./math-omml";
import { captionOf, quoted } from "./copy";
import { addressOf, citedHtml, columnWidths, drawnSize, FIGURE_SCALE, figureCite, figureKey, footnoteText, imageKey, listed, passageCite, pictureWidth, refLabel, tableCaption, tableGrid, type NotebookExport } from "./notebook-export";
import { textOf } from "./notebook-citations";
import { alignOf, FONTS, indentOf, INKS, isWrapped, MARGINS, MARKERS, namedAuthors, numbersOfSections, pageOf, PAPERS, standOf, wrappedSize, type Align } from "./notebook-format";
import { numbersOf, type Numbered, type OwnRefAttrs } from "./notebook-numbers";
import { statementHead, statementOf } from "./notebook-statements";
import { suggestionOf } from "./notebook-suggest";
import type { CitationAttrs, FigureAttrs, ImageAttrs, PassageAttrs } from "./notebook-schema";
import { pictureBytes } from "./save-file";

type Style = Partial<Pick<IRunOptions, "bold" | "italics" | "strike" | "superScript" | "subScript" | "font" | "style" | "color" | "shading">> & { underline?: Record<string, never> };
type Mutable = { -readonly [K in keyof Style]: Style[K] };

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
/** Inches of indent, in twentieths of a point. */
const INDENT = 720;
/** Followed by the number that a list starts at. */
const NUMBERS = "numbers";
const BULLETS = "bullets";
/** Twentieths of a point in a millimetre. */
const TWIPS = 1440 / 25.4;
const ALIGNED: Record<Align, (typeof AlignmentType)[keyof typeof AlignmentType]> = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };
const WIDEST = 600;
const TALLEST = 800;

/** Words with only the simple marks that references have. */
export function htmlRuns(html: string, base: Style = {}): TextRun[] {
  const runs: TextRun[] = [];
  const style: Mutable = { ...base };
  for (const [, close, tag, words] of html.matchAll(/<(\/?)(i|b|em|strong|sup|sub)>|([^<]+)/gi)) {
    if (words) runs.push(new TextRun({ ...style, text: textOf(words) }));
    else if (/^(?:i|em)$/i.test(tag)) style.italics = !close;
    else if (/^(?:b|strong)$/i.test(tag)) style.bold = !close;
    else if (/^sup$/i.test(tag)) style.superScript = !close;
    else style.subScript = !close;
  }
  return runs;
}

/** An equation that Word can edit, or its LaTeX when it can't be read. */
function equation(latex: string, display: boolean): ParagraphChild {
  const xml = latexToOmml(latex, display);
  return xml ? (ImportedXmlComponent.fromXmlString(xml) as unknown as ParagraphChild) : new TextRun({ text: latex, italics: true });
}

export async function toWord(source: NotebookExport): Promise<Blob> {
  const page = pageOf(source.doc.attrs?.page);
  const paper = PAPERS[page.paper];
  /** The width of the writing on a page, in twentieths of a point. */
  const PAGE = Math.round(((paper.width - 2 * MARGINS[page.margins]) * TWIPS - (page.columns === 2 ? 400 : 0)) / page.columns);
  const sections = numbersOfSections(source.doc);
  const authors = namedAuthors(page);
  let lists = 0;
  let changes = 0;
  const starts = new Set([1]);
  const cite = (cited: Parameters<typeof citedHtml>[1]): ParagraphChild[] => {
    const runs = htmlRuns(citedHtml(source, cited));
    const link = addressOf(source, cited);
    return link ? [new ExternalHyperlink({ link, children: runs })] : runs;
  };
  const { items, byAnchor, footnotes } = numbersOf(source);
  const bookmark = (anchor: string) => `_Ref${anchor.replace(/[^A-Za-z0-9]/g, "")}`;
  /** A number that Word counts, and counts again when something is moved there. */
  const counted = ({ kind, number, anchor }: Numbered, style: Style = {}): ParagraphChild => {
    const field = new SimpleField(`SEQ ${kind} \\* ARABIC`);
    field.addChildElement(new TextRun({ ...style, text: String(number) }));
    return anchor && byAnchor.has(anchor) ? new Bookmark({ id: bookmark(anchor), children: [field as unknown as ParagraphChild] }) : (field as unknown as ParagraphChild);
  };
  const captioned = (node: JSONContent, caption: string): ParagraphChild[] => {
    const item = items.get(node);
    const words = caption ? [new TextRun({ text: caption, italics: true })] : [];
    return item ? [new TextRun(`${item.kind} `), counted(item), ...(caption ? [new TextRun(". "), ...words] : [])] : words;
  };
  const referred = (ref: JSONContent, style: Style): ParagraphChild[] => {
    const { to } = ref.attrs as OwnRefAttrs;
    const item = byAnchor.get(to);
    if (!item) return [new TextRun({ ...style, text: refLabel(ref) })];
    return [new TextRun({ ...style, text: `${item.kind} ` }), new SimpleField(`REF ${bookmark(to)} \\h`, String(item.number)) as unknown as ParagraphChild];
  };
  const inline = (node: JSONContent, base: Style = {}): ParagraphChild[] =>
    (node.content ?? []).flatMap((child): ParagraphChild[] => {
      if (child.type === "citation") return cite(child.attrs as CitationAttrs);
      if (child.type === "inlineMath") return [equation(child.attrs?.latex as string, false)];
      if (child.type === "footnote") return [new FootnoteReferenceRun(footnotes.get(child)!)];
      if (child.type === "ownRef") return referred(child, base);
      if (child.type === "hardBreak") return [new TextRun({ break: 1 })];
      if (child.type !== "text") return inline(child, base);
      const style: Mutable = { ...base };
      let link: string | null = null;
      for (const mark of child.marks ?? []) {
        if (mark.type === "bold") style.bold = true;
        else if (mark.type === "italic") style.italics = true;
        else if (mark.type === "strike") style.strike = true;
        else if (mark.type === "underline") style.underline = {};
        else if (mark.type === "superscript") style.superScript = true;
        else if (mark.type === "subscript") style.subScript = true;
        else if (mark.type === "code") style.font = "Consolas";
        else if (mark.type === "ink" && Object.hasOwn(INKS, mark.attrs?.name)) style.color = INKS[mark.attrs!.name as string].paper;
        else if (mark.type === "marker" && Object.hasOwn(MARKERS, mark.attrs?.name)) style.shading = { type: ShadingType.CLEAR, color: "auto", fill: MARKERS[mark.attrs!.name as string].paper };
        else if (mark.type === "link") link = String(mark.attrs?.href ?? "");
      }
      const written = { ...style, ...(link ? { style: "Hyperlink" } : {}), text: child.text ?? "" };
      const suggestion = suggestionOf(child);
      if (suggestion) {
        // Word's own tracked changes.
        const change = { ...written, id: ++changes, author: authors.split(/[\n,;]/)[0].trim() || "Author", date: `${suggestion.at ?? new Date().toISOString().slice(0, 10)}T00:00:00Z` };
        const run = (suggestion.added ? new InsertedTextRun(change) : new DeletedTextRun(change)) as unknown as TextRun;
        return [link ? new ExternalHyperlink({ link, children: [run] }) : run];
      }
      const run = new TextRun(written);
      return [link ? new ExternalHyperlink({ link, children: [run] }) : run];
    });

  const list = (node: JSONContent, level: number): Array<Paragraph | Table> => {
    const start = Number(node.attrs?.start ?? 1);
    if (node.type === "orderedList") starts.add(start);
    const reference = node.type === "orderedList" ? `${NUMBERS}${start}` : BULLETS;
    const instance = level ? undefined : ++lists;
    return (node.content ?? []).flatMap((item) =>
      (item.content ?? []).flatMap((child, index) =>
        child.type === "bulletList" || child.type === "orderedList"
          ? list(child, level + 1)
          : index || child.type !== "paragraph"
            ? block(child, (level + 1) * (INDENT / 2))
            : [new Paragraph({ children: inline(child), numbering: { reference, level: Math.min(level, 3), instance: instance ?? lists } })],
      ),
    );
  };

  /** The room that a picture has, which is less in a table. */
  const most = WIDEST / page.columns;
  let widest = most;
  const pictured = (picture: { src: string; width: number; height: number }, own: number, size: number | null | undefined, name: string, description: string, keepNext: boolean, alignment: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.CENTER) => {
    const width = Math.min(pictureWidth(size, own, widest), (TALLEST * picture.width) / picture.height);
    return new Paragraph({
      alignment,
      keepNext,
      ...(keepNext ? {} : { spacing: { after: 160 } }),
      children: [
        new ImageRun({
          type: picture.src.startsWith("data:image/jpeg") ? "jpg" : "png",
          data: pictureBytes(picture.src),
          transformation: { width: Math.round(width), height: Math.max(1, Math.round((width * picture.height) / picture.width)) },
          altText: { name, title: name, description },
        }),
      ],
    });
  };

  /** Where a picture stands. One with the writing around it is in a table without lines, which Word
   *  lets float together with the caption. */
  const standing = (node: JSONContent, draw: (alignment: (typeof AlignmentType)[keyof typeof AlignmentType]) => Paragraph[]): Array<Paragraph | Table> => {
    const stand = standOf(node.attrs?.stand);
    if (!isWrapped(stand) || widest !== most) return draw(stand === "left" ? AlignmentType.LEFT : stand === "right" ? AlignmentType.RIGHT : AlignmentType.CENTER);
    const width = Math.round((PAGE * wrappedSize(node.attrs?.size as number | null)) / 100);
    const [before, after] = stand === "wrapLeft" ? [0, 200] : [200, 0];
    return [
      new Table({
        width: { size: width, type: WidthType.DXA },
        columnWidths: [width],
        borders: TableBorders.NONE,
        float: {
          horizontalAnchor: TableAnchorType.MARGIN,
          relativeHorizontalPosition: stand === "wrapLeft" ? RelativeHorizontalPosition.LEFT : RelativeHorizontalPosition.RIGHT,
          verticalAnchor: TableAnchorType.TEXT,
          absoluteVerticalPosition: 1,
          leftFromText: before,
          rightFromText: after,
          bottomFromText: 100,
        },
        rows: [new TableRow({ children: [new TableCell({ margins: { left: 0, right: 0 }, children: draw(AlignmentType.CENTER) })] })],
      }),
    ];
  };

  const block = (node: JSONContent, left = 0, base: Style = {}): Array<Paragraph | Table> => {
    const inset = left + indentOf(node.attrs?.indent) * INDENT;
    const indent = inset ? { left: inset } : undefined;
    const align = alignOf(node.attrs?.align);
    const alignment = align ? ALIGNED[align] : undefined;
    const spacing = { after: 160 };
    switch (node.type) {
      case "heading":
        return [new Paragraph({ heading: HEADINGS[Number(node.attrs?.level ?? 1) - 1] ?? HEADINGS[2], indent, alignment, children: [...(sections.has(node) ? [new TextRun(`${sections.get(node)}  `)] : []), ...inline(node)] })];
      case "taskList":
        return (node.content ?? []).flatMap((item) =>
          (item.content ?? []).flatMap((child, index) =>
            index || child.type !== "paragraph"
              ? block(child, left + INDENT / 2)
              : [new Paragraph({ indent: { left: left + INDENT / 2, hanging: INDENT / 2 }, children: [new TextRun(item.attrs?.checked ? "☑  " : "☐  "), ...inline(child)] })],
          ),
        );
      case "pageBreak":
        return [new Paragraph({ children: [new PageBreak()] })];
      case "contents":
        {
          const { title, of, rows } = listed(source, node, { items });
          return [
            ...(of === "headings" || !rows.length ? [] : [new Paragraph({ keepNext: true, spacing: { after: 60 }, children: [new TextRun({ text: title, bold: true })] })]),
            ...rows.map(({ label, text, depth }) => new Paragraph({ indent: { left: depth * (INDENT / 2) }, spacing: { after: 60 }, children: [new TextRun([label, text].filter(Boolean).join("  "))] })),
          ];
        }
      case "statement": {
        const item = items.get(node);
        const bold = (text: string) => new TextRun({ text, bold: true });
        const head: ParagraphChild[] = item ? [bold(`${item.kind} `), counted(item, { bold: true }), bold(`${statementHead(node, "")} `)] : [bold(`${statementHead(node, undefined)} `)];
        const [first, ...rest] = node.content ?? [];
        const begins = first?.type === "paragraph" ? [new Paragraph({ indent, spacing, children: [...head, ...inline(first, base)] })] : [new Paragraph({ indent, keepNext: true, children: head }), ...(first ? block(first, inset) : [])];
        return [...begins, ...rest.flatMap((child) => block(child, inset)), ...(statementOf(node.attrs?.kind) === "Proof" ? [new Paragraph({ alignment: AlignmentType.RIGHT, spacing, children: [new TextRun("□")] })] : [])];
      }
      case "blockquote":
        return (node.content ?? []).flatMap((child) => block(child, left + INDENT));
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return [new Paragraph({ indent: { left: left + INDENT, right: INDENT }, spacing, children: [new TextRun(`${quoted(attrs.quote)} `), ...cite(passageCite(attrs))] })];
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        const picture = source.pictures.get(figureKey(attrs));
        return standing(node, (alignment) => [
          ...(picture ? [pictured(picture, picture.width * FIGURE_SCALE, drawnSize(node), attrs.label || "Figure", attrs.caption, true, alignment)] : []),
          new Paragraph({ alignment, spacing, children: [...captioned(node, captionOf(attrs)), new TextRun(" "), ...cite(figureCite(attrs))] }),
        ]);
      }
      case "image": {
        const attrs = node.attrs as ImageAttrs;
        const picture = source.pictures.get(imageKey(attrs));
        const caption = captioned(node, attrs.caption.trim());
        if (!picture && !caption.length) return [];
        return standing(node, (alignment) => [
          ...(picture ? [pictured(picture, picture.width, drawnSize(node), "Picture", attrs.alt || attrs.caption.trim(), !!caption.length, alignment)] : []),
          ...(caption.length ? [new Paragraph({ alignment, spacing, children: caption })] : []),
        ]);
      }
      case "bulletList":
      case "orderedList":
        return list(node, 0);
      case "codeBlock":
        return (node.content ?? [])
          .map((child) => child.text ?? "")
          .join("")
          .split("\n")
          .map((text) => new Paragraph({ indent, children: [new TextRun({ text, font: "Consolas", size: 20 })] }));
      case "blockMath": {
        const item = items.get(node);
        if (item) {
          // In the middle, with the number at the right edge.
          const tabStops = [{ type: TabStopType.CENTER, position: PAGE / 2 }, { type: TabStopType.RIGHT, position: PAGE }];
          const tab = () => new TextRun({ children: [new Tab()] });
          return [new Paragraph({ tabStops, spacing, children: [tab(), equation(node.attrs?.latex as string, false), tab(), new TextRun("("), counted(item), new TextRun(")")] })];
        }
        return [new Paragraph({ alignment: AlignmentType.CENTER, spacing, children: [equation(node.attrs?.latex as string, true)] })];
      }
      case "horizontalRule":
        return [new Paragraph({ thematicBreak: true })];
      case "table": {
        const caption = captioned(node, tableCaption(node));
        const shares = columnWidths(node);
        const room = widest;
        widest = room / Math.max(1, ...tableGrid(node).map((row) => row.length)) - 15;
        const table = new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          ...(shares ? { columnWidths: shares.map((share) => Math.round(share * PAGE)) } : {}),
          rows: (node.content ?? []).map(
            (row) =>
              new TableRow({
                children: (row.content ?? []).map(
                  (cell) =>
                    new TableCell({
                      columnSpan: Number(cell.attrs?.colspan ?? 1),
                      rowSpan: Number(cell.attrs?.rowspan ?? 1),
                      children: (cell.content ?? []).flatMap((child) => block(child, 0, cell.type === "tableHeader" ? { bold: true } : {})),
                    }),
                ),
              }),
          ),
        });
        widest = room;
        return [...(caption.length ? [new Paragraph({ keepNext: true, spacing: { after: 80 }, children: caption })] : []), table, new Paragraph({})];
      }
      default:
        return [new Paragraph({ indent, alignment, spacing, children: inline(node, base) })];
    }
  };

  const body = (source.doc.content ?? []).flatMap((node) => block(node));
  const references = source.cites.references.map(
    ({ label, html }) =>
      new Paragraph({ indent: { left: INDENT / 2, hanging: INDENT / 2 }, spacing: { after: 120 }, children: [...(label ? [new TextRun(`${label} `)] : []), ...htmlRuns(html)] }),
  );
  const levels = (format: "bullet" | "decimal", start = 1) =>
    [0, 1, 2, 3].map((level) => ({
      level,
      start,
      format: format === "bullet" ? LevelFormat.BULLET : LevelFormat.DECIMAL,
      text: format === "bullet" ? "•" : `%${level + 1}.`,
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: (level + 1) * (INDENT / 2), hanging: INDENT / 4 + 80 } } },
    }));
  const document = new Document({
    title: source.title,
    footnotes: Object.fromEntries([...footnotes].map(([node, number]) => [number, { children: [new Paragraph({ children: [new TextRun(` ${footnoteText(node)}`)] })] }])),
    styles: { default: { document: { run: { font: FONTS[page.font].word, size: page.font === "times" ? 24 : 22 }, paragraph: { spacing: { line: page.spacing ? Math.round(page.spacing * 240) : 276, lineRule: LineRuleType.AUTO } } } } },
    numbering: { config: [{ reference: BULLETS, levels: levels("bullet") }, ...[...starts].map((start) => ({ reference: `${NUMBERS}${start}`, levels: levels("decimal", start) }))] },
    sections: [
      {
        properties: {
          page: {
            size: { width: Math.round(paper.width * TWIPS), height: Math.round(paper.height * TWIPS) },
            margin: Object.fromEntries(["top", "right", "bottom", "left"].map((side) => [side, Math.round(MARGINS[page.margins] * TWIPS)])),
          },
          ...(page.columns === 2 ? { column: { count: 2, space: 400, equalWidth: true } } : {}),
          ...(page.lineNumbers ? { lineNumbers: { countBy: 1, restart: LineNumberRestartFormat.CONTINUOUS } } : {}),
        },
        ...(page.header.trim() ? { headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: page.header.trim(), size: 18 })] })] }) } } : {}),
        ...(page.pageNumbers ? { footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT] })] })] }) } } : {}),
        children: [
          ...(source.title ? [new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 240 }, children: [new TextRun(source.title)] })] : []),
          ...(source.title && authors ? authors.split("\n").map((line) => new Paragraph({ children: [new TextRun(line.trim())] })) : []),
          ...body,
          ...(references.length ? [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("References")] }), ...references] : []),
        ],
      },
    ],
  });
  return Packer.toBlob(document);
}
