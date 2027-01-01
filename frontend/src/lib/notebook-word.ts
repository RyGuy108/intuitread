/** A notebook as a Word document. The library is large, so this file is loaded when it is asked for. */
import type { JSONContent } from "@tiptap/core";
import {
  AlignmentType,
  Bookmark,
  Document,
  ExternalHyperlink,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  ImportedXmlComponent,
  LevelFormat,
  LineRuleType,
  Packer,
  Paragraph,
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
import { addressOf, citedHtml, FIGURE_SCALE, figureCite, figureKey, footnoteText, imageKey, passageCite, pictureWidth, refLabel, tableCaption, tableGrid, type NotebookExport } from "./notebook-export";
import { textOf } from "./notebook-citations";
import { numbersOf, type Numbered, type OwnRefAttrs } from "./notebook-numbers";
import type { CitationAttrs, FigureAttrs, ImageAttrs, PassageAttrs } from "./notebook-schema";
import { pictureBytes } from "./save-file";

type Style = Partial<Pick<IRunOptions, "bold" | "italics" | "strike" | "superScript" | "subScript" | "font" | "style">> & { underline?: Record<string, never> };
type Mutable = { -readonly [K in keyof Style]: Style[K] };

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
/** Inches of indent, in twentieths of a point. */
const INDENT = 720;
/** Followed by the number that a list starts at. */
const NUMBERS = "numbers";
const BULLETS = "bullets";
/** The width of the writing on a page, in twentieths of a point. */
const PAGE = 9026;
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
  let lists = 0;
  const starts = new Set([1]);
  const cite = (cited: Parameters<typeof citedHtml>[1]): ParagraphChild[] => {
    const runs = htmlRuns(citedHtml(source, cited));
    const link = addressOf(source, cited);
    return link ? [new ExternalHyperlink({ link, children: runs })] : runs;
  };
  const { items, byAnchor, footnotes } = numbersOf(source);
  const bookmark = (anchor: string) => `_Ref${anchor.replace(/[^A-Za-z0-9]/g, "")}`;
  /** A number that Word counts, and counts again when something is moved there. */
  const counted = ({ kind, number, anchor }: Numbered): ParagraphChild => {
    const field = new SimpleField(`SEQ ${kind} \\* ARABIC`, String(number));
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
        else if (mark.type === "link") link = String(mark.attrs?.href ?? "");
      }
      const run = new TextRun({ ...style, ...(link ? { style: "Hyperlink" } : {}), text: child.text ?? "" });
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
  let widest = WIDEST;
  const pictured = (picture: { src: string; width: number; height: number }, own: number, size: number | null | undefined, name: string, description: string, keepNext: boolean) => {
    const width = Math.min(pictureWidth(size, own, widest), (TALLEST * picture.width) / picture.height);
    return new Paragraph({
      alignment: AlignmentType.CENTER,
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

  const block = (node: JSONContent, left = 0, base: Style = {}): Array<Paragraph | Table> => {
    const indent = left ? { left } : undefined;
    const spacing = { after: 160 };
    switch (node.type) {
      case "heading":
        return [new Paragraph({ heading: HEADINGS[Number(node.attrs?.level ?? 1) - 1] ?? HEADINGS[2], children: inline(node) })];
      case "blockquote":
        return (node.content ?? []).flatMap((child) => block(child, left + INDENT));
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return [new Paragraph({ indent: { left: left + INDENT, right: INDENT }, spacing, children: [new TextRun(`${quoted(attrs.quote)} `), ...cite(passageCite(attrs))] })];
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        const picture = source.pictures.get(figureKey(attrs));
        return [
          ...(picture ? [pictured(picture, picture.width * FIGURE_SCALE, attrs.size, attrs.label || "Figure", attrs.caption, true)] : []),
          new Paragraph({ alignment: AlignmentType.CENTER, spacing, children: [...captioned(node, captionOf(attrs)), new TextRun(" "), ...cite(figureCite(attrs))] }),
        ];
      }
      case "image": {
        const attrs = node.attrs as ImageAttrs;
        const picture = source.pictures.get(imageKey(attrs));
        const caption = captioned(node, attrs.caption.trim());
        return [
          ...(picture ? [pictured(picture, picture.width, attrs.size, "Picture", attrs.alt || attrs.caption.trim(), !!caption.length)] : []),
          ...(caption.length ? [new Paragraph({ alignment: AlignmentType.CENTER, spacing, children: caption })] : []),
        ];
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
        const room = widest;
        widest = room / Math.max(1, ...tableGrid(node).map((row) => row.length)) - 15;
        const table = new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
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
        return [new Paragraph({ indent, spacing, children: inline(node, base) })];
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
    styles: { default: { document: { run: { font: "Calibri", size: 22 }, paragraph: { spacing: { line: 276, lineRule: LineRuleType.AUTO } } } } },
    numbering: { config: [{ reference: BULLETS, levels: levels("bullet") }, ...[...starts].map((start) => ({ reference: `${NUMBERS}${start}`, levels: levels("decimal", start) }))] },
    sections: [
      {
        children: [
          ...(source.title ? [new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 240 }, children: [new TextRun(source.title)] })] : []),
          ...body,
          ...(references.length ? [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("References")] }), ...references] : []),
        ],
      },
    ],
  });
  return Packer.toBlob(document);
}
