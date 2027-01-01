// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";

import { NO_CITATIONS } from "./notebook-citations";
import { moveBlock } from "./notebook-edit";
import { toHtml, toMarkdown, type NotebookExport } from "./notebook-export";
import { latexBody } from "./notebook-latex";
import { countsBefore, itemsIn, numbersOf } from "./notebook-numbers";
import { countWords, notebookSchema } from "./notebook-schema";
import { trailAt } from "./notebook-trail";
import { toWord } from "./notebook-word";

const text = (words: string): JSONContent => ({ type: "text", text: words });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const image = (caption: string, anchor: string | null = null): JSONContent => ({ type: "image", attrs: { imageId: caption || "x", alt: "", caption, anchor } });
const figure = (label: string): JSONContent => ({ type: "figure", attrs: { paperId: "a", page: 2, label, caption: `${label}: Theirs`, work: null } });
const math = (latex: string, anchor: string | null = null): JSONContent => ({ type: "blockMath", attrs: { latex, anchor } });
const table = (anchor: string | null, ...inside: JSONContent[]): JSONContent => ({
  type: "table",
  attrs: { caption: "Scores", anchor },
  content: [{ type: "tableRow", content: [{ type: "tableCell", content: [...inside, p(text("x"))] }] }],
});
const ref = (to: string, kind: string, label = ""): JSONContent => ({ type: "ownRef", attrs: { to, kind, label } });
const note = (words: string): JSONContent => ({ type: "footnote", attrs: { text: words } });

let editor: Editor;
const open = (...content: JSONContent[]) => (editor = new Editor({ extensions: notebookSchema({ numbered: true }), content: { type: "doc", content } }));
afterEach(() => editor?.destroy());
const labels = () => {
  const found: string[] = [];
  editor.state.doc.descendants((node) => void (node.type.name === "ownRef" && found.push(node.attrs.label as string)));
  return found;
};
const at = (caption: string) => itemsIn(editor.state.doc).find((item) => item.caption === caption)!.pos;

describe("numbers in the editor", () => {
  it("count figures, tables and equations each by themselves, and not what is in a table", () => {
    open(image("One"), figure("Table 3"), table(null, image("In a cell")), math("a=b"), math("c=d \\tag{9}"), figure("Figure 7"));
    expect(itemsIn(editor.state.doc).map(({ label }) => label)).toEqual(["Figure 1", "Table 1", "Table 2", "Equation 1", "Figure 2"]);
    expect([...numbersOf({ doc: editor.getJSON(), numbered: true }).items.values()].map(({ label }) => label)).toEqual(["Figure 1", "Table 1", "Table 2", "Equation 1", "Figure 2"]);
    expect(numbersOf({ doc: editor.getJSON() }).items.size).toBe(0);
    expect(countsBefore(editor.state.doc, at("Scores"))).toEqual({ Figure: 1, Table: 1, Equation: 0 });
  });

  it("are set right in references when something is moved, and when that is undone", () => {
    open(image("One", "a1"), image("Two", "b2"), p(ref("a1", "Figure"), text(" and "), ref("b2", "Figure")));
    editor.commands.insertContentAt(editor.state.doc.content.size, p(text("End")));
    expect(labels()).toEqual(["Figure 1", "Figure 2"]);
    moveBlock(editor, at("Two"), -1);
    expect(labels()).toEqual(["Figure 2", "Figure 1"]);
    editor.commands.undo();
    expect(labels()).toEqual(["Figure 1", "Figure 2"]);
  });

  it("say so when what a reference leads to is gone, until it is back", () => {
    open(image("One", "a1"), p(ref("a1", "Figure"), text(" shows.")));
    editor.commands.deleteRange({ from: 0, to: 1 });
    expect(labels()).toEqual(["Figure ?"]);
    editor.commands.insertContentAt(0, [image("New"), image("One", "a1")]);
    expect(labels()).toEqual(["Figure 2"]);
  });

  it("leave a reference with what it was made for when that is copied above it", () => {
    open(p(text("Start")), image("One", "a1"), p(ref("a1", "Figure")));
    editor.commands.insertContentAt(0, image("One", "a1"));
    expect(labels()).toEqual(["Figure 2"]);
    expect(itemsIn(editor.state.doc).map(({ anchor }) => anchor)).toEqual([null, "a1"]);
  });

  it("show only when they are wanted, but always on footnotes", () => {
    open(image("One"), p(text("So"), note("A note")));
    expect([...editor.view.dom.querySelectorAll<HTMLElement>(".nbNumbered")].map((each) => each.getAttribute("style"))).toEqual(['--number: "Figure 1. ";', '--number: "1";']);
    editor.commands.setNumbered(false);
    expect(editor.view.dom.querySelectorAll(".nbNumbered")).toHaveLength(1);
  });

  it("are kept by copying, read in the sentence and counted as words", () => {
    const content = [image("One", "a1"), p(text("As "), ref("a1", "Figure", "Figure 1"), text(" shows"), note("But see Lee"), text("."))];
    open(...content);
    editor.commands.setContent(editor.getHTML());
    expect(editor.getJSON()).toMatchObject({ content });
    expect(countWords({ type: "doc", content })).toBe(7);
    editor.commands.setTextSelection(3);
    expect(trailAt(editor).sentence).toBe("As Figure 1 shows.");
  });
});

const PICTURE = { src: "data:image/png;base64,iVBORw0KGgo=", width: 100, height: 50 };
const DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Aim"), note("In short")] },
    image("Second", "b2"),
    image("First", "a1"),
    table("t1"),
    math("a=b", "e1"),
    math("\\begin{align}a&=b\\\\c&=d\\end{align}"),
    p(ref("a1", "Figure", "Figure 2"), text(", "), ref("b2", "Figure", "Figure 1"), text(", "), ref("t1", "Table", "Table 1"), text(", "), ref("e1", "Equation", "Equation 1"), text(", "), ref("zz", "Figure", "Figure ?"), note("100% sure")),
  ],
};
const source = (more: Partial<NotebookExport> = {}): NotebookExport => ({
  title: "",
  doc: DOC,
  cites: NO_CITATIONS,
  works: new Map(),
  numbered: true,
  pictures: new Map([["own:First", PICTURE], ["own:Second", PICTURE]]),
  ...more,
});

describe("numbers in what is exported", () => {
  it("are LaTeX's own, with a label for what is referred to", () => {
    const { body } = latexBody(source(), "apa");
    expect(body).toContain("\\section[Aim]{Aim\\footnote{In short}}");
    expect(body).toMatch(/\\caption\{\\textit\{Second\}\}\\label\{fig:b2\}[\s\S]*\\caption\{\\textit\{First\}\}\\label\{fig:a1\}/);
    expect(body).toContain("\\caption{\\textit{Scores}}\\label{tab:t1}\\\\");
    expect(body).toContain("\\begin{equation}\\label{eq:e1}\na=b\n\\end{equation}");
    expect(body).toContain("\\begin{equation}\n\\begin{aligned}a&=b\\\\c&=d\\end{aligned}\n\\end{equation}");
    expect(body).toContain("Figure~\\ref{fig:a1}, Figure~\\ref{fig:b2}, Table~\\ref{tab:t1}, Equation~\\ref{eq:e1}, Figure ?\\footnote{100\\% sure}");
  });

  it("are left out of LaTeX when the notebook doesn't number", () => {
    const { body } = latexBody(source({ numbered: false }), "apa");
    expect(body).toContain("\\caption*{\\textit{First}}");
    expect(body).toContain("\\[\na=b\n\\]");
    expect(body).toContain("Figure 2, Figure 1, Table 1");
    expect(body).not.toMatch(/\\ref|\\label/);
  });

  it("are fields and footnotes in Word, which it can count again", async () => {
    const files = unzipSync(new Uint8Array(await (await toWord(source())).arrayBuffer()));
    const body = strFromU8(files["word/document.xml"]);
    const fields = [...body.matchAll(/w:instr="([^"]+)"[^>]*>.*?<w:t[^>]*>([^<]*)</g)].map(([, instruction, words]) => [instruction, words]);
    expect(fields).toEqual([
      ["SEQ Figure \\* ARABIC", "1"], ["SEQ Figure \\* ARABIC", "2"], ["SEQ Table \\* ARABIC", "1"], ["SEQ Equation \\* ARABIC", "1"], ["SEQ Equation \\* ARABIC", "2"],
      ["REF _Refa1 \\h", "2"], ["REF _Refb2 \\h", "1"], ["REF _Reft1 \\h", "1"], ["REF _Refe1 \\h", "1"],
    ]); // prettier-ignore
    // Each reference leads to the number of its own figure.
    expect(body).toMatch(/w:name="_Refb2"[\s\S]*Second[\s\S]*w:name="_Refa1"[\s\S]*First/);
    expect([...body.matchAll(/<w:footnoteReference w:id="(\d+)"/g)].map(([, id]) => id)).toEqual(["1", "2"]);
    const notes = strFromU8(files["word/footnotes.xml"]);
    expect(notes).toMatch(/w:id="1"[\s\S]*In short[\s\S]*w:id="2"[\s\S]*100% sure/);
  });

  it("are words in Markdown and on a page", () => {
    const words = toMarkdown(source());
    for (const expected of ["## Aim[^1]", "*Figure 1. Second*", "*Figure 2. First*", "*Table 1. Scores*", "a=b\n$$\n\n(1)", "Figure 2, Figure 1, Table 1, Equation 1, Figure ?[^2]", "[^1]: In short\n[^2]: 100% sure"]) expect(words).toContain(expected);
    const page = toHtml(source(), (latex) => `<m>${latex}</m>`);
    for (const expected of ["Aim<sup>1</sup>", "<i>Figure 1. Second</i>", '<div class="numbered"><m>a=b</m><span>(1)</span></div>', '<hr><p class="footnote"><sup>1</sup> In short</p>']) expect(page).toContain(expected);
    expect(toMarkdown(source({ from: { Figure: 3, Table: 0, Equation: 0 } }))).toContain("*Figure 4. Second*");
  });
});
