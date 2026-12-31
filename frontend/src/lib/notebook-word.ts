/** A notebook as a Word document. The library is large, so this file is loaded when it is asked for. */
import type { JSONContent } from "@tiptap/core";
import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IRunOptions,
  type ParagraphChild,
} from "docx";

import { addressOf, captionOf, citedHtml, figureCite, figureKey, passageCite, type NotebookExport } from "./notebook-export";
import { textOf } from "./notebook-citations";
import type { CitationAttrs, FigureAttrs, PassageAttrs } from "./notebook-schema";

type Style = Partial<Pick<IRunOptions, "bold" | "italics" | "strike" | "superScript" | "subScript" | "font" | "style">> & { underline?: Record<string, never> };
type Mutable = { -readonly [K in keyof Style]: Style[K] };

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
/** Inches of indent, in twentieths of a point. */
const INDENT = 720;
const NUMBERS = "numbers";
const BULLETS = "bullets";
const WIDEST = 600;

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

const pictureBytes = (src: string) => Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (char) => char.charCodeAt(0));

export async function toWord(source: NotebookExport): Promise<Blob> {
  let lists = 0;
  const cite = (cited: Parameters<typeof citedHtml>[1]): ParagraphChild[] => {
    const runs = htmlRuns(citedHtml(source, cited));
    const link = addressOf(source, cited);
    return link ? [new ExternalHyperlink({ link, children: runs })] : runs;
  };
  const inline = (node: JSONContent): ParagraphChild[] =>
    (node.content ?? []).flatMap((child): ParagraphChild[] => {
      if (child.type === "citation") return cite(child.attrs as CitationAttrs);
      if (child.type === "inlineMath") return [new TextRun({ text: child.attrs?.latex as string, italics: true })];
      if (child.type === "hardBreak") return [new TextRun({ break: 1 })];
      if (child.type !== "text") return inline(child);
      const style: Mutable = {};
      let link: string | null = null;
      for (const mark of child.marks ?? []) {
        if (mark.type === "bold") style.bold = true;
        else if (mark.type === "italic") style.italics = true;
        else if (mark.type === "strike") style.strike = true;
        else if (mark.type === "underline") style.underline = {};
        else if (mark.type === "code") style.font = "Consolas";
        else if (mark.type === "link") link = String(mark.attrs?.href ?? "");
      }
      const run = new TextRun({ ...style, ...(link ? { style: "Hyperlink" } : {}), text: child.text ?? "" });
      return [link ? new ExternalHyperlink({ link, children: [run] }) : run];
    });

  const list = (node: JSONContent, level: number): Array<Paragraph | Table> => {
    const reference = node.type === "orderedList" ? NUMBERS : BULLETS;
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

  const block = (node: JSONContent, left = 0): Array<Paragraph | Table> => {
    const indent = left ? { left } : undefined;
    const spacing = { after: 160 };
    switch (node.type) {
      case "heading":
        return [new Paragraph({ heading: HEADINGS[Number(node.attrs?.level ?? 1) - 1] ?? HEADINGS[2], children: inline(node) })];
      case "blockquote":
        return (node.content ?? []).flatMap((child) => block(child, left + INDENT));
      case "passage": {
        const attrs = node.attrs as PassageAttrs;
        return [new Paragraph({ indent: { left: left + INDENT, right: INDENT }, spacing, children: [new TextRun(`${attrs.quote} `), ...cite(passageCite(attrs))] })];
      }
      case "figure": {
        const attrs = node.attrs as FigureAttrs;
        const picture = source.pictures.get(figureKey(attrs));
        const shrink = picture ? Math.min(1.35, WIDEST / picture.width, 800 / picture.height) : 1;
        return [
          ...(picture
            ? [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  keepNext: true,
                  children: [
                    new ImageRun({
                      type: "png",
                      data: pictureBytes(picture.src),
                      transformation: { width: Math.round(picture.width * shrink), height: Math.round(picture.height * shrink) },
                      altText: { name: attrs.label || "Figure", title: attrs.label || "Figure", description: attrs.caption },
                    }),
                  ],
                }),
              ]
            : []),
          new Paragraph({ alignment: AlignmentType.CENTER, spacing, children: [new TextRun({ text: `${captionOf(attrs)} `, italics: true }), ...cite(figureCite(attrs))] }),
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
      case "blockMath":
        return [new Paragraph({ alignment: AlignmentType.CENTER, spacing, children: [new TextRun({ text: node.attrs?.latex as string, italics: true })] })];
      case "horizontalRule":
        return [new Paragraph({ thematicBreak: true })];
      case "table":
        return [
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: (node.content ?? []).map(
              (row) =>
                new TableRow({
                  children: (row.content ?? []).map(
                    (cell) =>
                      new TableCell({
                        columnSpan: Number(cell.attrs?.colspan ?? 1),
                        rowSpan: Number(cell.attrs?.rowspan ?? 1),
                        children: (cell.content ?? []).flatMap((child) => block(child)),
                      }),
                  ),
                }),
            ),
          }),
          new Paragraph({}),
        ];
      default:
        return [new Paragraph({ indent, spacing, children: inline(node) })];
    }
  };

  const body = (source.doc.content ?? []).flatMap((node) => block(node));
  const references = source.cites.references.map(
    ({ label, html }) =>
      new Paragraph({ indent: { left: INDENT / 2, hanging: INDENT / 2 }, spacing: { after: 120 }, children: [...(label ? [new TextRun(`${label} `)] : []), ...htmlRuns(html)] }),
  );
  const levels = (format: "bullet" | "decimal") =>
    [0, 1, 2, 3].map((level) => ({
      level,
      format: format === "bullet" ? LevelFormat.BULLET : LevelFormat.DECIMAL,
      text: format === "bullet" ? "•" : `%${level + 1}.`,
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: (level + 1) * (INDENT / 2), hanging: INDENT / 4 + 80 } } },
    }));
  const document = new Document({
    title: source.title,
    styles: { default: { document: { run: { font: "Calibri", size: 22 }, paragraph: { spacing: { line: 276 } } } } },
    numbering: { config: [{ reference: BULLETS, levels: levels("bullet") }, { reference: NUMBERS, levels: levels("decimal") }] },
    sections: [
      {
        children: [
          ...(source.title ? [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(source.title)] })] : []),
          ...body,
          ...(references.length ? [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("References")] }), ...references] : []),
        ],
      },
    ],
  });
  return Packer.toBlob(document);
}
