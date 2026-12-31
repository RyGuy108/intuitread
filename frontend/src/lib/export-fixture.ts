import type { JSONContent } from "@tiptap/core";
import { citationNode } from "./notebook-clips";
import type { CitedWork } from "./notebook-citations";
/** A notebook with one of everything, for the tests of the exports. */
const work = (id: string, authors: string[], title: string, more: Partial<CitedWork> = {}): CitedWork => ({ id, title, authors, year: 2020, venue: null, doi: null, arxiv_id: null, source_url: null, created_at: id, ...more });
export const WORKS = new Map([
  ["paper:a", work("a", ["Yuxin Wang", "José Müller", "Ann Lee"], "Attention & 50% of_the $O(n^2)$ cost", { arxiv_id: "2005.14165" })],
  ["paper:b", work("b", ["Bea Young"], "Second", { doi: "10.1016/S0140-6736(05)1_2", venue: "Journal of Tests", page_range: "770-778", page_count: 9 })],
]);
const text = (words: string, ...marks: string[]): JSONContent => ({ type: "text", text: words, marks: marks.map((type) => ({ type })) });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const li = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
export const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
export const FIGURE = { paperId: "a", page: 5, label: "Figure 3", caption: "Figure 3: Loss_x & α vs. n", cut: null, width: 200, height: 100, work: null };
const cell = (type: string, words: string, attrs = {}): JSONContent => ({ type, attrs: { colspan: 1, rowspan: 1, ...attrs }, content: [p(text(words))] });
export const PICTURE = { imageId: "own", alt: "A [sketch]", caption: "My 50% sketch", width: 900, height: 300, size: 50 };
export const DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Results & #1 {x}")] },
    p(text("My view: ", "bold"), text("costs ~50% \\ less_x^2 α≤3 “so” -- 𝑥² \"q\" "), citationNode({ paperId: "a", page: 4 }), text(". "), citationNode({ paperId: "b", page: 2, narrative: true }), text(" agrees, see "), citationNode({ paperId: "a", object: "Figure 3" }), text(".")),
    p({ type: "hardBreak" }, text("[after] "), { type: "text", text: "a link", marks: [{ type: "link", attrs: { href: "https://x.org/a_b?c=1&d=50%25#e" } }] }, text(" code--x_y", "code"), text(" gone", "strike"), text(" u", "underline"), text(" E=mc"), text("2", "superscript"), text(" H"), text("2", "subscript"), text("O")),
    { type: "passage", attrs: { paperId: "a", page: 4, pageEnd: 5, quote: "Exact words, with 5% & eﬃcient α.", work: null } },
    { type: "blockquote", content: [p(text("An ordinary quote."))] },
    { type: "figure", attrs: FIGURE },
    { type: "image", attrs: PICTURE },
    p(text("Inline "), { type: "inlineMath", attrs: { latex: "\\hat{y}=\\frac{a_1}{\\sqrt{b}}" } }, text(" and wrong "), { type: "inlineMath", attrs: { latex: "\\frac{a" } }),
    { type: "blockMath", attrs: { latex: "\\left(\\sum_{i=1}^{n} x_i^2\\right)=\\int_0^1 f(t)\\,dt\n\n+\\mathbb{R}" } },
    { type: "blockMath", attrs: { latex: "\\begin{aligned}a&=b\\\\c&=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\end{aligned}" } },
    { type: "bulletList", content: [li(p(text("[one]")), { type: "orderedList", attrs: { start: 3 }, content: [li(p(text("three"))), li(p(text("four")))] }), li(p(text("two")))] },
    { type: "codeBlock", attrs: { language: "py" }, content: [text("def f(x):\n    return x -- 1 # ok_{}\n\n[x]")] },
    { type: "horizontalRule" },
    { type: "table", attrs: { caption: "Scores & costs" }, content: [{ type: "tableRow", content: [cell("tableHeader", "A", { colspan: 2 }), cell("tableHeader", "B & C")] }, { type: "tableRow", content: [cell("tableCell", "tall", { rowspan: 2 }), cell("tableCell", "1"), cell("tableCell", "2")] }, { type: "tableRow", content: [cell("tableCell", "3"), cell("tableCell", "4")] }] },
  ],
};
