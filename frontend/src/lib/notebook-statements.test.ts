// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { strFromU8, unzipSync, zipSync, strToU8 } from "fflate";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { loadFormatter, type Formatter } from "./citation-engine";
import { PIXEL } from "./export-fixture";
import { NO_CITATIONS } from "./notebook-citations";
import { toHtml, toMarkdown, type NotebookExport } from "./notebook-export";
import { toLatex } from "./notebook-latex";
import { abbreviationsIn, longForm } from "./notebook-lists";
import { itemsIn } from "./notebook-numbers";
import { notebookSchema } from "./notebook-schema";
import { accepted } from "./notebook-suggest";
import { toWord } from "./notebook-word";
import { pageRules } from "./print";
import { pageOf } from "./notebook-format";
import { fromWord, ommlToLatex } from "./word-import";

const text = (words: string, marks?: JSONContent["marks"]): JSONContent => ({ type: "text", text: words, ...(marks ? { marks } : {}) });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", ...(content.length ? { content } : {}) });
const statement = (kind: string, title: string, ...content: JSONContent[]): JSONContent => ({ type: "statement", attrs: { kind, title, anchor: kind === "Theorem" ? "t1" : null }, content });
const image = (caption: string): JSONContent => ({ type: "image", attrs: { imageId: caption, alt: "", caption, width: 1, height: 1, size: null } });

const DOC: JSONContent = {
  type: "doc",
  attrs: { page: { columns: 2, lineNumbers: true, header: 'Draft "1"', authors: "Ada Lovelace", blind: true } },
  content: [
    { type: "contents", attrs: { of: "figures" } },
    { type: "contents", attrs: { of: "abbreviations" } },
    p(text("A randomized controlled trial (RCT) was run.")),
    statement("Definition", "", p(text("A set is open."))),
    statement("Theorem", "Main", p(text("It holds.")), p(text("Always."))),
    statement("Theorem", "", p(text("So does this."))),
    statement("Proof", "", p(text("By "), { type: "ownRef", attrs: { to: "t1", kind: "Theorem", label: "Theorem 1" } }, text("."))),
    image("First picture"),
  ],
};
const source = (doc: JSONContent, numbered = true): NotebookExport => ({ title: "Paper", doc, cites: NO_CITATIONS, works: new Map(), pictures: new Map(), numbered });

let format: Formatter;
beforeAll(async () => void (format = await loadFormatter("apa")), 30_000);
let editor: Editor;
afterEach(() => editor?.destroy());

describe("theorems and the like", () => {
  it("are counted each for itself, and keep what they are in a copy", () => {
    editor = new Editor({ extensions: notebookSchema(), content: DOC });
    expect(itemsIn(editor.state.doc).map(({ label }) => label)).toEqual(["Definition 1", "Theorem 1", "Theorem 2", "Figure 1"]);
    const html = editor.getHTML();
    editor.commands.setContent(html);
    expect(editor.getJSON().content!.filter(({ type }) => type === "statement").map(({ attrs }) => [attrs!.kind, attrs!.title])).toEqual([["Definition", ""], ["Theorem", "Main"], ["Theorem", ""], ["Proof", ""]]);
  });

  it("have their heads in every file, whether or not figures are numbered", () => {
    for (const numbered of [true, false]) {
      expect(toMarkdown(source(DOC, numbered))).toContain("**Theorem 1 (Main).** It holds.\n\nAlways.");
      expect(toHtml(source(DOC, numbered))).toContain("<b>Theorem 1 (Main).</b> It holds.");
    }
    const tex = toLatex(source(DOC), format, "apa").files["main.tex"];
    expect(tex).toContain("\\begin{theorem}[{Main}]\\label{thm:t1}\nIt holds.\n\nAlways.\n\\end{theorem}");
    expect(tex).toContain("By Theorem~\\ref{thm:t1}.");
    expect(tex).toMatch(/\\newtheorem\{theorem\}\{Theorem\}/);
    expect(tex).not.toContain("\\newtheorem{lemma}");
  });
});

describe("lists and pages", () => {
  it("list figures and the abbreviations that are spelled out", () => {
    const markdown = toMarkdown(source(DOC));
    expect(markdown).toContain("**Figures**\n\n- Figure 1: First picture");
    expect(markdown).toContain("- RCT: randomized controlled trial");
    expect(toLatex(source(DOC), format, "apa").files["main.tex"]).toContain("\\listoffigures");
  });

  it("know an abbreviation from other brackets", () => {
    expect(longForm("we used magnetic resonance imaging", "MRI")).toBe("magnetic resonance imaging");
    expect(abbreviationsIn(["Results (USA) and Table (A1). Heart rate variability (HRV), body mass indexes (BMIs)."])).toEqual([
      { short: "BMI", long: "body mass indexes" },
      { short: "HRV", long: "Heart rate variability" },
    ]);
  });

  it("have two columns, line numbers and a header, and no authors for a blind review", async () => {
    const tex = toLatex(source(DOC), format, "apa").files["main.tex"];
    for (const each of ["twocolumn", "\\linenumbers", "fancyhdr"]) expect(tex).toContain(each);
    expect(pageRules(pageOf(DOC.attrs!.page))).toMatch(/@top-right \{ content: "Draft \\22 1\\22 "/);
    const xml = strFromU8(unzipSync(new Uint8Array(await (await toWord(source(DOC))).arrayBuffer()))["word/document.xml"]);
    expect(xml).toMatch(/<w:cols[^>]*w:num="2"/);
    expect(xml).toContain("w:lnNumType");
    for (const file of [tex, xml, toHtml(source(DOC)), toMarkdown(source(DOC))]) expect(file).not.toContain("Lovelace");
  });
});

describe("a Word file", () => {
  const keep = (data: Uint8Array, type: string) => Promise.resolve({ imageId: `${type} ${data.length > 0}`, alt: "", caption: "", width: 1, height: 1, size: null });
  const written: JSONContent = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [text("Methods")] },
      p(text("Plain, "), text("bold", [{ type: "bold" }]), text(" and "), text("linked", [{ type: "link", attrs: { href: "https://example.org/" } }]), { type: "footnote", attrs: { text: "A note." } }),
      p(text("It was "), text("very ", [{ type: "suggestDelete", attrs: { at: "2027-01-01" } }]), text("quite ", [{ type: "suggestAdd", attrs: { at: "2027-01-01" } }]), text("good.")),
      { type: "bulletList", content: [{ type: "listItem", content: [p(text("one")), { type: "bulletList", content: [{ type: "listItem", content: [p(text("inner"))] }] }] }, { type: "listItem", content: [p(text("two"))] }] },
      { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(text("third"))] }] },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 2, rowspan: 1 }, content: [p(text("wide"))] }] }, { type: "tableRow", content: [{ type: "tableCell", attrs: {}, content: [p(text("a"))] }, { type: "tableCell", attrs: {}, content: [p(text("b"))] }] }] },
      { type: "blockMath", attrs: { latex: "\\frac{a}{b}" } },
      image("pic"),
    ],
  };

  it("comes back as it was sent, with its tracked changes", async () => {
    const file = await toWord({ ...source(written, false), pictures: new Map([["own:pic", { src: PIXEL, width: 1, height: 1 }]]) });
    const { title, doc, lost } = await fromWord(new Uint8Array(await file.arrayBuffer()), keep);
    expect([title, lost]).toEqual(["Paper", 0]);
    // The editor takes it as it is.
    editor = new Editor({ extensions: notebookSchema(), content: doc, enableContentCheck: true });
    const plain = JSON.stringify(doc);
    expect(doc.content![0]).toMatchObject({ type: "heading", attrs: { level: 1 } });
    expect(doc.content![1].content).toMatchObject([{ text: "Plain, " }, { text: "bold", marks: [{ type: "bold" }] }, { text: " and " }, { text: "linked", marks: [{ type: "link", attrs: { href: "https://example.org/" } }] }, { type: "footnote", attrs: { text: "A note." } }]);
    expect(accepted(doc).content![2].content!.map((each) => each.text).join("")).toBe("It was quite good.");
    expect(plain).toMatch(/"very ","marks":\[\{"type":"suggestDelete","attrs":\{"at":"2027-01-01"/);
    const lists = doc.content!.filter(({ type }) => /List$/.test(type!));
    expect(lists.map(({ type, attrs, content }) => [type, attrs?.start, content!.length])).toEqual([["bulletList", undefined, 2], ["orderedList", 3, 1]]);
    expect(lists[0].content![0].content![1]).toMatchObject({ type: "bulletList" });
    expect(doc.content!.find(({ type }) => type === "table")!.content!.map((row) => row.content!.map(({ attrs }) => attrs!.colspan))).toEqual([[2], [1, 1]]);
    expect(plain).toContain("\\\\frac{a}{b}");
    expect(plain).toContain('"imageId":"image/png true"');
  });

  it("is refused when it is something else", async () => {
    await expect(fromWord(strToU8("no zip"), keep)).rejects.toThrow("isn’t a Word file");
    await expect(fromWord(zipSync({ "a.txt": strToU8("a") }), keep)).rejects.toThrow("isn’t a Word file");
  });

  it("has equations that are read as LaTeX", () => {
    const math = (xml: string) => ommlToLatex(new DOMParser().parseFromString(`<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${xml}</m:oMath>`, "application/xml").documentElement);
    const r = (words: string) => `<m:r><m:t>${words}</m:t></m:r>`;
    expect(math(`<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r("i=1")}</m:sub><m:sup>${r("n")}</m:sup><m:e><m:sSup><m:e>${r("x")}</m:e><m:sup>${r("2")}</m:sup></m:sSup></m:e></m:nary>`)).toBe("\\sum_{i=1}^{n} {x}^{2}");
    expect(math(`<m:rad><m:radPr/><m:deg/><m:e>${r("x")}</m:e></m:rad>`)).toBe("\\sqrt{x}");
  });
});
