// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";

import type { EvidenceCell } from "./api";
import { citationsIn } from "./notebook-citations";
import { insertClip } from "./notebook-edit";
import { answerAt, evidenceTable, fillEvidence, fillWith, openRows, quotesOf, UNANSWERED } from "./notebook-evidence";
import { toHtml, toMarkdown } from "./notebook-export";
import { countWords, notebookSchema } from "./notebook-schema";

const work = (title: string) => ({ title, authors: ["Ada Lovelace"], year: 2020, venue: null, doi: null, arxiv_id: null, source_url: null });
const papers = [
  { id: "a", work: work("First") },
  { id: "b", work: work("Second") },
];
const line = (words: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text: words }] });
const found = (answer: string, quote = `Of ${answer}.`, page = 4): EvidenceCell => ({ state: "found", answer, quote, page_number: page, page_end: null });
const without = (state: "not_reported" | "not_found" | "failed"): EvidenceCell => ({ state, answer: "", quote: null, page_number: null, page_end: null });

let editor: Editor;
function open(...content: JSONContent[]): Editor {
  editor?.destroy();
  return (editor = new Editor({ extensions: notebookSchema(), content: { type: "doc", content } }));
}
afterEach(() => editor?.destroy());

const tableAt = () => {
  let at = -1;
  editor.state.doc.descendants((node, pos) => void (at < 0 && node.type.name === "table" && (at = pos)));
  return at;
};
/** The words of each row's answers. */
const words = (): string[][] => {
  const rows: string[][] = [];
  editor.state.doc.nodeAt(tableAt())!.forEach((row, _offset, index) => {
    if (!index) return;
    rows.push([]);
    row.forEach((cell, _inside, column) => void (column && rows.at(-1)!.push(cell.textContent.trim())));
  });
  return rows;
};
const cellPos = (row: number, column: number) => {
  const at = tableAt();
  const table = editor.state.doc.nodeAt(at)!;
  let pos = at + 1;
  for (let index = 0; index < row; index++) pos += table.child(index).nodeSize;
  pos += 1;
  for (let index = 0; index < column; index++) pos += table.child(row).child(index).nodeSize;
  return pos;
};
const typeIn = (row: number, column: number, text: string) => editor.commands.insertContentAt(cellPos(row, column) + 2, text);
const fill = (ask: (paper: string, questions: string[]) => Promise<EvidenceCell[]>, rows = openRows(editor.state.doc, tableAt())) =>
  fillEvidence(editor, tableAt(), rows, { ask: (row) => ask(row.paper_id, row.questions), workOf: (id) => papers.find((each) => each.id === id)?.work ?? null, onProgress: () => undefined });

describe("finding answers", () => {
  it("asks each paper once, for the cells that are empty", () => {
    open(evidenceTable(papers, ["How many?", "Which?"]));
    typeIn(1, 1, "40 people");
    expect(openRows(editor.state.doc, tableAt())).toEqual([
      { paper_id: "a", questions: ["Which?"] },
      { paper_id: "b", questions: ["How many?", "Which?"] },
    ]);
  });

  it("puts the answer with its quote and page, and tells the three other outcomes apart", async () => {
    open(line("Before"), evidenceTable(papers, ["How many?", "Which?"]));
    const result = await fill(async (paper) => (paper === "a" ? [found("48 plants"), without("not_reported")] : [without("not_found"), without("failed")]));
    expect(words()).toEqual([["48 plants", "Not reported"], ["Not found in the text", "Failed"]]);
    expect(result).toEqual({ filled: 1, error: null });
    expect(quotesOf(answerAt(editor.state.doc, cellPos(1, 1))!.node)[0]).toMatchObject({ paperId: "a", page: 4, quote: "Of 48 plants." });
    // What could not be found or failed can be tried again; what a paper does not report is an answer.
    expect(openRows(editor.state.doc, tableAt())).toEqual([{ paper_id: "b", questions: ["How many?", "Which?"] }]);
    await fill(async () => [found("52"), without("failed")]);
    expect(words()[1]).toEqual(["52", "Failed"]);
  });

  it("never touches what the writer wrote, also while it is looking", async () => {
    open(evidenceTable(papers, ["How many?"]));
    let answer: (cells: EvidenceCell[]) => void = () => undefined;
    const filling = fill((paper) => (paper === "a" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve([without("failed")])));
    await Promise.resolve();
    editor.commands.insertContentAt(0, line("Written above meanwhile"));
    typeIn(1, 1, "Mine");
    answer([found("Theirs")]);
    await filling;
    expect(words()).toEqual([["Mine"], ["Failed"]]);
    // A word of ours that they changed is theirs.
    typeIn(2, 1, "It ");
    expect(openRows(editor.state.doc, tableAt())).toEqual([]);
  });

  it("marks the cells of a paper that failed, and goes on with the others", async () => {
    open(evidenceTable(papers, ["How many?"]));
    const result = await fill(async (paper) => {
      if (paper === "a") throw new Error("the model is busy");
      return [found("12")];
    });
    expect(words()).toEqual([[UNANSWERED.failed], ["12"]]);
    expect(result).toEqual({ filled: 1, error: "the model is busy" });
  });

  it("stops asking once the table is gone", async () => {
    open(line("Before"), evidenceTable(papers, ["How many?"]));
    const asked: string[] = [];
    const rows = openRows(editor.state.doc, tableAt());
    await fillEvidence(editor, tableAt(), rows, {
      together: 1,
      workOf: () => null,
      onProgress: () => undefined,
      ask: async ({ paper_id }) => {
        asked.push(paper_id);
        editor.commands.setContent({ type: "doc", content: [line("Gone")] });
        return [found("1")];
      },
    });
    expect(asked).toEqual(["a"]);
    expect(editor.getText()).toBe("Gone");
  });

  it("keeps money as it is and shows math as math", async () => {
    open(evidenceTable(papers.slice(0, 1), ["Cost?", "Level?"]));
    await fill(async () => [found("$5 and $6 a day"), found("$p < 0.05$ for all")]);
    expect(words()[0]).toEqual(["$5 and $6 a day", "for all"]);
    expect(answerAt(editor.state.doc, cellPos(1, 2))!.node.firstChild!.firstChild!.type.name).toBe("inlineMath");
  });
});

describe("filling a cell from a highlight", () => {
  const passage = { type: "passage" as const, paperId: "a", page: 7, pageEnd: null, quote: "Plants watered at night bore more fruit.", color: null, noteId: "n1", noteKind: "highlight" as const, work: work("First") };

  it("puts one that is inserted or dropped there in the cell, and adds the source to an answer", () => {
    open(evidenceTable(papers, ["What?", "Why?"]));
    typeIn(1, 2, "Less evaporation");
    insertClip(editor, passage, [], cellPos(1, 1) + 2);
    insertClip(editor, passage, [], cellPos(1, 2) + 2);
    expect(words()[0]).toEqual(["“Plants watered at night bore more fruit.”", "Less evaporation"]);
    for (const column of [1, 2]) expect(quotesOf(answerAt(editor.state.doc, cellPos(1, column))!.node)).toMatchObject([{ page: 7, quote: passage.quote, noteId: "n1" }]);
    expect(editor.getJSON().content!.some(({ type }) => type === "passage")).toBe(false);
  });

  it("shortens a long one, and keeps all of it as the quote", () => {
    open(evidenceTable(papers, ["What?"]));
    const quote = `${"word ".repeat(60)}end.`;
    fillWith(editor, answerAt(editor.state.doc, cellPos(1, 1))!, { ...passage, quote });
    expect(words()[0][0].length).toBeLessThan(150);
    expect(words()[0][0]).toMatch(/^“word .*word…”$/);
    expect(quotesOf(answerAt(editor.state.doc, cellPos(1, 1))!.node)[0].quote).toBe(quote);
  });

  it("leaves other tables and the column of papers to the writer", () => {
    open(evidenceTable(papers, ["What?"]));
    expect(answerAt(editor.state.doc, cellPos(1, 0) + 1)).toBeNull();
    expect(answerAt(editor.state.doc, cellPos(0, 1) + 1)).toBeNull();
    open({ type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [line("x")] }, { type: "tableCell", content: [line("y")] }] }] });
    expect(answerAt(editor.state.doc, 8)).toBeNull();
  });
});

it("survives a copy, and is exported with the pages of its quotes", async () => {
  open(evidenceTable(papers, ["How many?"]));
  await fill(async (paper) => (paper === "a" ? [found("48 plants")] : [without("not_found")]));
  const doc = editor.getJSON();
  const html = editor.getHTML();
  open();
  editor.commands.setContent(html);
  expect(editor.getJSON()).toEqual(doc);
  expect(openRows(editor.state.doc, tableAt())).toEqual([{ paper_id: "b", questions: ["How many?"] }]);

  const source = { title: "", doc, cites: { inText: new Map(), references: [] }, works: new Map(), pictures: new Map(), appUrl: "" } as unknown as Parameters<typeof toMarkdown>[0];
  expect(toMarkdown(source)).toMatch(/\| .*Lovelace.*2020.* \| 48 plants .*p\. 4.* \|/);
  expect(toMarkdown(source)).toContain("Not found in the text");
  expect(toHtml(source)).toMatch(/48 plants .*p\. 4/);
  expect(citationsIn(doc)).toHaveLength(3);
  expect(countWords(doc)).toBe(1 + 2 + 2 + 5);
});
