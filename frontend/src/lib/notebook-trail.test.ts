import { getSchema } from "@tiptap/core";
import type { Editor, JSONContent } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vitest";

import type { NotebookUse } from "./api";
import { notebookSchema } from "./notebook-schema";
import { claimsIn, goToUse, placeOfBlock, placeOfUse, receiveUses, sentenceAt, trailAt, usesOfNote } from "./notebook-trail";

const cite = (paperId: string, more: object = {}): JSONContent => ({ type: "citation", attrs: { paperId, page: 2, ...more } });
const text = (words: string): JSONContent => ({ type: "text", text: words });
const DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [text("One claim "), cite("a", { noteId: "n1" }), text(". Two "), cite("b"), cite("b"), text(" goes on. Three. "), cite("c"), text(" Four has none.")] },
    { type: "passage", attrs: { paperId: "a", page: 3, quote: "Exact words of the paper." } },
  ],
};
const schema = getSchema(notebookSchema());
const doc = schema.nodeFromJSON(DOC);
const at = (selection: TextSelection | NodeSelection) => trailAt({ state: EditorState.create({ doc, selection }) } as unknown as Editor);
const caret = (words: string) => {
  let place = 0;
  doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes(words)) place = pos + node.text!.indexOf(words) + 1;
  });
  return at(TextSelection.create(doc, place));
};

describe("the trail behind a sentence", () => {
  it("tells one sentence from the next, with a citation after the full stop in the one before", () => {
    expect(sentenceAt("It works. \ufffc Then more.", 3)).toEqual([0, 12]);
    expect(sentenceAt("It works. \ufffc Then more.", 14)).toEqual([12, 22]);
    expect(sentenceAt("So. He et al. show, e.g. in Fig. 2, that it works. Next.", 8)).toEqual([4, 51]);
    expect(sentenceAt("", 0)).toEqual([0, 0]);
  });

  it("finds what the sentence at the caret cites, each place once", () => {
    expect(caret("One")).toMatchObject({ sentence: "One claim.", sources: [{ paperId: "a", noteId: "n1" }] });
    expect(caret("goes")).toMatchObject({ sentence: "Two goes on.", sources: [{ paperId: "b" }] });
    expect(caret("goes").sources).toHaveLength(1);
    expect(caret("Three")).toMatchObject({ sentence: "Three.", sources: [{ paperId: "c" }] });
    expect(caret("Four")).toEqual({ sentence: "Four has none.", sources: [] });
  });

  it("knows where a block starts, if it is still there", () => {
    expect(placeOfBlock(doc, 0)).toBe(0);
    expect(doc.nodeAt(placeOfBlock(doc, 1)!)?.type.name).toBe("passage");
    expect(placeOfBlock(doc, 2)).toBeNull();
  });

  it("goes through a whole notebook", () => {
    const { sourced, sentences } = claimsIn(DOC);
    expect(sentences).toBe(4);
    expect(sourced.map(({ sentence, sources }) => [sentence, ...sources.map((source) => source.paperId)])).toEqual([["One claim.", "a"], ["Two goes on.", "b"], ["Three.", "c"], ["", "a"]]);
  });

  it("takes a selected passage by itself", () => {
    const passage = at(NodeSelection.create(doc, doc.child(0).nodeSize));
    expect(passage).toMatchObject({ sentence: "", sources: [{ paperId: "a", quote: "Exact words of the paper." }] });
  });
});

const use = (more: Partial<NotebookUse>): NotebookUse => ({ notebook_id: "nb", notebook_title: "", at: 0, note_id: null, page: 3, quote: "", label: "", sentence: "", ...more });

describe("where a note is used", () => {
  it("goes by the note, or by the same words on the same page", () => {
    const uses = [use({ note_id: "n1" }), use({ note_id: "n2", quote: "Exact words of the paper." }), use({ quote: "exact words of the paper" }), use({ quote: "Exact words of the paper.", page: 4 }), use({ quote: "paper" })];
    expect(usesOfNote(uses, { id: "n1", page: 3, quote: "The exact words of the paper." })).toEqual([uses[0], uses[2]]);
  });

  it("finds it in the document though the writing before it changed", () => {
    expect(placeOfUse(doc, use({ at: 9, quote: "Exact words of the paper." }), "a")).toBe(doc.child(0).nodeSize);
    expect(placeOfUse(doc, use({ quote: "Gone." }), "a")).toBeNull();
  });

  it("waits for the notebook that is being opened", () => {
    const wanted = { notebookId: "nb", paperId: "a", use: use({}) };
    goToUse(wanted);
    const other = vi.fn();
    const receive = vi.fn();
    receiveUses("other", other)();
    const stop = receiveUses("nb", receive);
    expect(other).not.toHaveBeenCalled();
    expect(receive).toHaveBeenCalledExactlyOnceWith(wanted);
    stop();
  });
});
