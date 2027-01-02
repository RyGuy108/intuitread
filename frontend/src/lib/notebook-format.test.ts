// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { loadFormatter, type Formatter } from "./citation-engine";
import { PICTURE, PIXEL } from "./export-fixture";
import { NO_CITATIONS } from "./notebook-citations";
import { figureFiles, imageKey, toHtml, toMarkdown, type NotebookExport } from "./notebook-export";
import { pageOf, sectionNumbers, standOf, wrappedSize } from "./notebook-format";
import { toLatex } from "./notebook-latex";
import { notebookSchema } from "./notebook-schema";
import { toWord } from "./notebook-word";
import { pageRules } from "./print";

const text = (words: string, marks: JSONContent["marks"] = []): JSONContent => ({ type: "text", text: words, marks });
const p = (words: string, attrs: JSONContent["attrs"] = {}): JSONContent => ({ type: "paragraph", attrs, content: [text(words)] });
const h = (level: number, words: string): JSONContent => ({ type: "heading", attrs: { level }, content: [text(words)] });

let editor: Editor;
function open(...content: JSONContent[]): Editor {
  editor?.destroy();
  return (editor = new Editor({ extensions: notebookSchema(), content: { type: "doc", content } }));
}
afterEach(() => editor?.destroy());

describe("what the writer held is kept to what is known", () => {
  it("has the plain page for anything else", () => {
    expect(pageOf({ font: "url(x)", spacing: 9, paper: "a4", authors: 3 })).toEqual({ ...pageOf(null), paper: "a4" });
    expect(standOf("top")).toBeNull();
    expect([wrappedSize(null), wrappedSize(100), wrappedSize(30)]).toEqual([45, 75, 30]);
  });

  it("numbers sections, but not an abstract and what follows the paper", () => {
    const headings: Array<[number, string]> = [[1, "Abstract"], [1, "Introduction"], [2, "Aims"], [2, "Scope"], [1, "Methods"], [1, "Acknowledgments"]];
    expect(sectionNumbers(headings.map(([level, words]) => ({ level, text: words }))).map((each) => each ?? "")).toEqual(["", "1", "1.1", "1.2", "2", ""]);
  });
});

describe("the lines that are selected", () => {
  it("are aligned and indented, and no further than they can be", () => {
    open(p("one"), p("two"), p("three"));
    editor.chain().setTextSelection({ from: 2, to: 8 }).setAlign("justify").indentBy(9).run();
    expect(editor.getJSON().content!.slice(0, 3).map(({ attrs }) => [attrs!.align, attrs!.indent])).toEqual([["justify", 8], ["justify", 8], [null, 0]]);
    editor.commands.indentBy(-9);
    expect(editor.getJSON().content![0].attrs!.indent).toBe(0);
  });

  it("take a color, and lose their looks but not their links", () => {
    open({ type: "paragraph", content: [text("one", [{ type: "link", attrs: { href: "https://a.org" } }, { type: "bold" }])] });
    editor.chain().selectAll().setInk("red").setMarker("green").setAlign("center").run();
    expect(editor.getHTML()).toMatch(/data-ink="red"/);
    editor.chain().selectAll().clearFormat().run();
    const [line] = editor.getJSON().content!;
    expect(line.attrs!.align).toBeNull();
    expect(line.content![0].marks!.map(({ type }) => type)).toEqual(["link"]);
  });

  it("read back from their own HTML", () => {
    open(p("one", { align: "right", indent: 2 }), { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [p("done")] }] }, { type: "pageBreak" }, { type: "contents" }, p("end"));
    const before = editor.getJSON();
    editor.commands.setContent(editor.getHTML());
    expect(editor.getJSON().content).toEqual(before.content);
  });
});

describe("every format", () => {
  let format: Formatter;
  beforeAll(async () => {
    format = await loadFormatter("apa");
  });
  const page = { ...pageOf(null), font: "times" as const, spacing: 2 as const, paper: "a4" as const, sections: true, pageNumbers: true, authors: "Ada & Alan\nSomewhere" };
  const what = (stand: string): NotebookExport => ({
    title: "Draft",
    doc: {
      type: "doc",
      attrs: { page },
      content: [
        { type: "contents" },
        h(1, "Abstract"),
        h(1, "Introduction"),
        { type: "image", attrs: { ...PICTURE, stand, size: 40 } },
        { type: "paragraph", attrs: { align: "center" }, content: [text("red", [{ type: "ink", attrs: { name: "red" } }]), text("lit", [{ type: "marker", attrs: { name: "yellow" } }])] },
        { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [p("done")] }] },
        { type: "pageBreak" },
        h(2, "Aims"),
      ],
    },
    works: new Map(),
    pictures: new Map([[imageKey(PICTURE), { src: PIXEL, width: 900, height: 300 }]]),
    cites: NO_CITATIONS,
  });

  it("LaTeX puts the words around a picture, and has the pages as they were set", () => {
    const main = toLatex(what("wrapRight"), format, "apa").files["main.tex"];
    expect(main).toMatch(/\\begin\{wrapfigure\}\{r\}\{0\.40\\linewidth\}/);
    for (const each of ["\\tableofcontents", "\\section*{Abstract}", "\\section{Introduction}", "\\clearpage", "Ada \\& Alan", "a4paper"]) expect(main).toContain(each);
  });

  it("the page to print floats the picture", () => {
    const made = what("wrapLeft");
    const html = toHtml(made);
    expect(html).toMatch(/float: ?left/);
    expect(pageRules(page)).toContain("size: 210mm 297mm");
    expect(html).toContain("1.1");
  });

  it("keeps the widths that columns were dragged to", () => {
    const cell = (width: number) => ({ type: "tableCell", attrs: { colspan: 1, rowspan: 1, colwidth: [width] }, content: [p("x")] });
    const made = { ...what("left"), doc: { type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [cell(100), cell(300)] }] }] } };
    expect(toHtml(made)).toMatch(/width: ?25(\.0+)?%/);
    expect(toLatex(made, format, "apa").files["main.tex"]).toContain("0.2500\\linewidth");
  });

  it("Markdown keeps the lists to tick", () => {
    const made = what("wrapLeft");
    expect(toMarkdown(made, { links: true, images: figureFiles(made, "images") })).toContain("- [x] done");
  });

  it("Word floats the picture, and has the font, spacing and page numbers", async () => {
    const files = unzipSync(new Uint8Array(await (await toWord(what("wrapRight"))).arrayBuffer()));
    const document = strFromU8(files["word/document.xml"]);
    expect(document).toContain("<w:tblpPr");
    expect(document).toContain("<w:br w:type=\"page\"/>");
    expect(Object.keys(files).some((name) => name.includes("footer"))).toBe(true);
    expect(strFromU8(files["word/styles.xml"])).toContain("Times New Roman");
  });
});
