import { readFileSync } from "node:fs";

import { strFromU8, unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";

import { loadFormatter, registerStyle, type Formatter } from "./citation-engine";
import { DOC, FIGURE, PICTURE, PIXEL, WORKS } from "./export-fixture";
import { latexToOmml } from "./math-omml";
import { citationsIn, formatCitations } from "./notebook-citations";
import { figureFiles, figureKey, imageKey, toHtml, toMarkdown, type NotebookExport } from "./notebook-export";
import { escapeTex, toLatex } from "./notebook-latex";
import { toWord } from "./notebook-word";

let format: Formatter;
beforeAll(async () => {
  await registerStyle("ieee", readFileSync("public/csl/ieee.csl", "utf8"));
  format = await loadFormatter("apa");
});
const source = (style: string, works = WORKS): NotebookExport => ({
  title: "On *this* & that_1",
  doc: DOC,
  works,
  pictures: new Map([
    [figureKey(FIGURE), { src: PIXEL, width: 200, height: 100 }],
    [imageKey(PICTURE), { src: PIXEL, width: 900, height: 300 }],
  ]),
  cites: formatCitations(citationsIn(DOC), works, format, style),
});

describe("toLatex", () => {
  it("cites with keys that are in the .bib file, and with pages", () => {
    const { files, images, needsXeLatex } = toLatex(source("apa"), format, "apa");
    const main = files["main.tex"];
    expect(main).toContain("\\citep[p.~4]{wang2020attention}. \\citet[p.~771]{young2020second} agrees, see \\citep[Figure 3]{wang2020attention}");
    expect(main).toContain("“Exact words, with 5\\% \\& efficient \\ensuremath{\\alpha}.” \\citep[pp.~4--5]{wang2020attention}");
    for (const [, key] of main.matchAll(/\\cite\w*(?:\[[^\]]*\])?\{([^}]+)\}/g)) expect(files["references.bib"]).toContain(`{${key},`);
    expect(images.map(({ path }) => path)).toEqual(["figures/figure-3.png", "figures/picture.png"]);
    expect(main).toContain("{figures/figure-3.png}");
    expect(needsXeLatex).toBe(false);
  });

  it("uses \\cite and numbers for a numbered style", () => {
    const main = toLatex(source("ieee"), format, "ieee").files["main.tex"];
    expect(main).toContain("\\cite[p.~4]{wang2020attention}");
    expect(main).toContain("\\bibliographystyle{IEEEtranN}");
  });

  it("keeps equations, and shows one that would stop LaTeX as text", () => {
    const main = toLatex(source("apa"), format, "apa").files["main.tex"];
    expect(main).toContain("$\\hat{y}=\\frac{a_1}{\\sqrt{b}}$ and wrong \\texttt{\\textbackslash{}frac\\{a}");
    expect(main).not.toMatch(/\\\[[^\]]*\n\n[^\]]*\\\]/);
  });

  it("asks for XeLaTeX when there are letters that pdfLaTeX has not got", () => {
    const works = new Map(WORKS).set("paper:b", { ...WORKS.get("paper:b")!, title: "深度学习", authors: ["王 伟"] });
    const { files, needsXeLatex } = toLatex(source("apa", works), format, "apa");
    expect(needsXeLatex).toBe(true);
    expect(files["main.tex"]).toContain("xeCJK");
    expect(files["references.bib"]).toContain("title = {深度学习}");
  });

  it("escapes what LaTeX would read as commands", () => {
    expect(escapeTex("a_b 50% #1 {x} ~ \\ ^ & $5 -- x² ﬁt")).toBe("a\\_b 50\\% \\#1 \\{x\\} \\textasciitilde{} \\textbackslash{} \\textasciicircum{} \\& \\$5 -{}- x\\textsuperscript{2} fit");
  });
});

it("BibTeX keeps formulas and other scripts in a title", () => {
  const bib = format.bibtex({ ...WORKS.get("paper:a")!, title: "Сеть of $O(n^2)$ & é" }, "bibtex");
  expect(bib).toContain("Сеть of {$O(n^2)$} \\& {\\' e}");
});

it("Markdown links citations to their works and shows the figures beside it", () => {
  const what = source("ieee");
  const markdown = toMarkdown(what, { links: true, images: figureFiles(what, "images") });
  expect(markdown).toContain("[\\[1, p. 4\\]](https://arxiv.org/abs/2005.14165)");
  expect(markdown).toContain("(https://doi.org/10.1016/S0140-6736%2805%291_2)");
  expect(markdown).toContain("![Figure 3](images/figure-3.png)");
  expect(markdown).toContain("| A |   | B & C |\n| --- | --- | --- |\n| tall | 1 | 2 |\n|   | 3 | 4 |");
});

it("Word gets equations it can edit, linked citations and the references", async () => {
  const files = unzipSync(new Uint8Array(await (await toWord(source("apa"))).arrayBuffer()));
  const document = strFromU8(files["word/document.xml"]);
  expect(document.match(/<m:oMath[ >]/g)).toHaveLength(3);
  expect(document).toContain("<m:rad>");
  expect(document).toContain("(Wang et al., 2020, pp. 4–5)");
  expect(document).toContain("770–778");
  expect(strFromU8(files["word/_rels/document.xml.rels"])).toContain("https://arxiv.org/abs/2005.14165");
});

it("reads sums, fences, accents and matrices into Word's equations", () => {
  const xml = latexToOmml("\\left(\\sum_{i=1}^n x_i\\right) = \\bar{y} + \\begin{matrix}a&b\\end{matrix} < \\mathrm{max}", true)!;
  for (const tag of ["m:d>", '<m:chr m:val="∑"/>', "<m:bar>", "<m:mr>", "&lt;", ">max<"]) expect(xml).toContain(tag);
  expect(latexToOmml("\\frac{a", false)).toBeNull();
});

it("every format has the writer's own pictures, table captions, superscript and subscript", async () => {
  const what = source("apa");
  const main = toLatex(what, format, "apa").files["main.tex"];
  expect(main).toContain("width=0.50\\linewidth,height=560bp,keepaspectratio]{figures/picture.png}\n\\caption*{\\textit{My 50\\% sketch}}");
  expect(main).toContain("\\caption*{\\textit{Scores \\& costs}}\\\\\n\\hline");
  expect(main).toContain("E=mc\\textsuperscript{2} H\\textsubscript{2}O");

  const markdown = toMarkdown(what, { images: figureFiles(what, "images") });
  expect(markdown).toContain("![A sketch](images/picture.png)\n\n*My 50% sketch*");
  expect(markdown).toContain("*Scores & costs*\n\n| A |");
  expect(markdown).toContain("E=mc<sup>2</sup> H<sub>2</sub>O");

  const html = toHtml(what);
  expect(html).toContain('width="300"></p><p><i>My 50% sketch</i></p>');
  expect(html).toContain("<i>Scores &amp; costs</i></p><table");

  const document = strFromU8(unzipSync(new Uint8Array(await (await toWord(what)).arrayBuffer()))["word/document.xml"]);
  for (const words of ["My 50% sketch", "Scores &amp; costs", '<w:vertAlign w:val="superscript"/>', '<w:vertAlign w:val="subscript"/>', `cx="${300 * 9525}" cy="${100 * 9525}"`]) expect(document).toContain(words);
});
