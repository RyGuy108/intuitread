// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";

import { takeOver } from "./notebook-edit";
import { toMarkdown } from "./notebook-export";
import { NO_CITATIONS } from "./notebook-citations";
import { Comments, findPlaces, movedComments, placeAt, rangeOf, showComments, threadAt, type NotebookComment } from "./notebook-comments";
import { notebookSchema } from "./notebook-schema";

const line = (...words: Array<string | JSONContent>): JSONContent => ({ type: "paragraph", content: words.map((each) => (typeof each === "string" ? { type: "text", text: each } : each)) });
const bold = (text: string): JSONContent => ({ type: "text", text, marks: [{ type: "bold" }] });
const math: JSONContent = { type: "inlineMath", attrs: { latex: "x" } };
const docOf = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

let editor: Editor;
function open(...content: JSONContent[]): Editor {
  editor?.destroy();
  return (editor = new Editor({ extensions: [...notebookSchema(), Comments], content: docOf(...content) }));
}
afterEach(() => editor?.destroy());

/** Where the words are for the nth time. */
function at(words: string, nth = 0) {
  const found: Array<{ from: number; to: number }> = [];
  editor.state.doc.descendants((node, pos) => {
    for (let i = node.isText ? node.text!.indexOf(words) : -1; i >= 0; i = node.text!.indexOf(words, i + 1)) found.push({ from: pos + i, to: pos + i + words.length });
  });
  return found[nth];
}
const place = (words: string, nth = 0) => placeAt(editor.state.doc, at(words, nth))!;
const comment = (words: string, nth = 0, more: Partial<NotebookComment> = {}): NotebookComment => ({ id: "c1", thread_id: null, ...place(words, nth), body: "Why?", author: "", created_at: "", resolved_at: null, ...more });
const now = (id = "c1") => {
  const range = rangeOf(editor.state, id);
  return range && editor.state.doc.textBetween(range.from, range.to, "\n");
};

describe("finding the words again", () => {
  it("tells words that stand there more than once apart by what is around them", () => {
    open(line("The model works. It is slow."), line("The model fails. It is fast."));
    for (const nth of [0, 1]) expect(findPlaces(editor.state.doc, [place("The model", nth)])).toEqual([at("The model", nth)]);
  });
  it("finds them across formatting, equations and paragraphs", () => {
    open(line("One ", bold("two"), " three ", math, " four"), line("Five six"));
    const range = { from: at("two").from, to: at("Five").to };
    const where = placeAt(editor.state.doc, range)!;
    expect(where.quote).toBe("two three \ufffc four\nFive");
    expect(findPlaces(editor.state.doc, [where])).toEqual([range]);
  });
  it("has no place without words", () => {
    open(line("One ", math, " two"));
    const from = at("One ").to;
    expect(placeAt(editor.state.doc, { from, to: from + 1 })).toBeNull();
    expect(placeAt(editor.state.doc, { from, to: from })).toBeNull();
  });
});

describe("in the writing", () => {
  it("moves along, and notices when the words themselves were changed", () => {
    open(line("We use two heads in all."));
    showComments(editor, [comment("two heads")]);
    editor.commands.insertContentAt(1, "Here: ");
    expect(now()).toBe("two heads");
    expect(movedComments(editor.state)).toEqual([]);
    editor.commands.insertContentAt(at("heads").from, "attention ");
    expect(now()).toBe("two attention heads");
    expect(movedComments(editor.state)).toMatchObject([{ id: "c1", place: { quote: "two attention heads" } }]);
  });
  it("loses deleted words and finds them when they come back", () => {
    open(line("We use two heads in all."));
    showComments(editor, [comment("two heads")]);
    const { from, to } = at("two heads");
    editor.view.dispatch(editor.state.tr.delete(from, to));
    expect(now()).toBeNull();
    editor.view.dispatch(editor.state.tr.insertText("two heads", 1));
    showComments(editor, [comment("two heads")]);
    expect(now()).toBe("two heads");
  });
  it("stays when another window wrote", () => {
    open(line("We use two heads in all."), line("End."));
    showComments(editor, [comment("two heads")]);
    takeOver(editor, docOf(line("Now we use two heads in all."), line("The end.")));
    expect(now()).toBe("two heads");
  });
  it("shows nothing of a resolved one, and the closest of several at a place", () => {
    open(line("We use two heads in all."));
    showComments(editor, [comment("use two heads in", 0, { id: "wide" }), comment("heads", 0, { id: "close" }), comment("We", 0, { id: "done", resolved_at: "2027-01-01" })]);
    expect(editor.view.dom.querySelectorAll(".nbCommented").length).toBeGreaterThan(0);
    expect(threadAt(editor.state, at("heads").from + 1)).toBe("close");
    expect(threadAt(editor.state, at("use").from + 1)).toBe("wide");
    expect(threadAt(editor.state, 1)).toBeNull();
    expect(rangeOf(editor.state, "done")).toBeNull();
  });
  it("leaves the document, what is copied and what is exported as they were", () => {
    open(line("We use two heads in all."));
    const before = [editor.getJSON(), editor.getHTML()];
    showComments(editor, [comment("two heads")]);
    expect([editor.getJSON(), editor.getHTML()]).toEqual(before);
    expect(editor.can().undo()).toBe(false);
    expect(toMarkdown({ title: "", doc: editor.getJSON(), cites: NO_CITATIONS, works: new Map(), pictures: new Map() })).toBe("We use two heads in all.\n");
  });
});
