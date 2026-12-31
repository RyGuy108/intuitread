import { readFileSync } from "node:fs";

import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";

import { loadFormatter, registerStyle } from "./citation-engine";
import { citationsIn, formatCitations, signature, textOf, type CitedWork } from "./notebook-citations";
import { citationNode } from "./notebook-clips";
import { toHtml, toMarkdown } from "./notebook-export";
import { around } from "./notebook-peek";

const work = (id: string, author: string, title: string): CitedWork => ({
  id,
  title,
  authors: [author],
  year: 2020,
  venue: null,
  doi: null,
  arxiv_id: "2005.14165",
  source_url: null,
  created_at: "",
});
const works = new Map([
  ["paper:b", work("b", "Bea Young", "Second")],
  ["paper:a", work("a", "Bea Young", "First")],
]);
const cite = (paperId: string, more = {}) => citationNode({ paperId, ...more });
const text = (words: string, ...marks: string[]): JSONContent => ({ type: "text", text: words, marks: marks.map((type) => ({ type })) });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });

const doc: JSONContent = {
  type: "doc",
  content: [
    p(text("Bold ", "bold"), text("and 2*3 "), cite("b", { page: 4 }), text(", "), cite("a", { narrative: true, showPage: false })),
    { type: "passage", attrs: { paperId: "b", page: 4, pageEnd: null, quote: "exact <words>", work: null } },
    { type: "bulletList", content: [{ type: "listItem", content: [p(text("one"))] }, { type: "listItem", content: [p(text("two"))] }] },
  ],
};
await registerStyle("ieee", readFileSync("public/csl/ieee.csl", "utf8"));
const format = await loadFormatter("apa");
const written = (style: string) => {
  const cites = formatCitations(citationsIn(doc), works, format, style);
  return { cites, inText: citationsIn(doc).map((cited) => textOf(cites.inText.get(signature(cited))!)) };
};

describe("formatCitations", () => {
  it("tells two works of one author and year apart, and puts a name in the sentence", () => {
    const { inText, cites } = written("apa");
    expect(inText).toEqual(["(Young, 2020b, p. 4)", "Young (2020a)", "(Young, 2020b, p. 4)"]);
    expect(cites.references.map(({ key }) => key)).toEqual(["paper:a", "paper:b"]);
  });

  it("numbers works in the order they are cited", () => {
    const { inText, cites } = written("ieee");
    expect(inText).toEqual(["[1, p. 4]", "Young [2]", "[1, p. 4]"]);
    expect(cites.references.map(({ key }) => key)).toEqual(["paper:b", "paper:a"]);
  });
});

describe("exports", () => {
  const source = { title: "On *this*", doc, works, pictures: new Map(), cites: written("ieee").cites };

  it("writes Markdown that reads back as it was", () => {
    const markdown = toMarkdown(source);
    expect(markdown).toContain("# On \\*this\\*\n\n**Bold** and 2\\*3 [1, p. 4], Young [2]\n\n> “exact \\<words\\>” [1, p. 4]\n\n- one\n- two\n\n## References\n\n[1] ");
  });

  it("writes rich text with each citation linked to its work", () => {
    const html = toHtml(source);
    expect(html).toContain('<a href="https://arxiv.org/abs/2005.14165">[1, p. 4]</a>');
    expect(html).toContain("exact &lt;words&gt;");
    expect(html).toContain("<h2>References</h2>");
  });
});

describe("around a cited sentence", () => {
  const line = (left: number, top: number) => ({ left, right: left + 200, top, bottom: top + 10, text: "", items: [] }) as never;

  it("shows the lines beside it in its own column, up to a gap", () => {
    const lines = [60, 72, 84, 96, 160].map((top) => line(50, top));
    const other = [60, 72, 84].map((top) => line(300, top));
    const box = around([...lines, ...other], [{ left: 80, right: 200, top: 84, bottom: 94 }]);
    expect(box.right).toBeLessThan(300);
    expect(box.bottom).toBeGreaterThan(105);
    expect(box.bottom).toBeLessThan(160);
    expect(box.top).toBeLessThan(74);
  });
});
