// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { client, type NotebookPlace } from "./api";
import { insertInline } from "./notebook-edit";
import { anchorHeading, findLinks, headingsIn, openLink, resolveLink, takeAnchors, withAnchor, withLinksAsText } from "./notebook-links";
import { countWords, notebookSchema, type NotebookLinkAttrs } from "./notebook-schema";
import { claimsIn, placeOfHeading } from "./notebook-trail";

const text = (words: string): JSONContent => ({ type: "text", text: words });
const h = (words: string, anchor: string | null = null): JSONContent => ({ type: "heading", attrs: { level: 2, anchor }, content: words ? [text(words)] : [] });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const attrs = (more: Partial<NotebookLinkAttrs> = {}): NotebookLinkAttrs => ({ notebookId: "m", headingId: null, title: "Methods", heading: null, ...more });
const link = (more: Partial<NotebookLinkAttrs> = {}): JSONContent => ({ type: "notebookLink", attrs: attrs(more) });
const place = (id: string, title: string, headings: Array<[string, string | null]> = [], deleted = false): NotebookPlace => ({
  notebook_id: id,
  title,
  deleted,
  headings: headings.map(([words, anchor]) => ({ text: words, level: 2, anchor })),
});

let editor: Editor;
const open = (...content: JSONContent[]) => (editor = new Editor({ extensions: notebookSchema(), content: { type: "doc", content } }));
beforeEach(() => vi.restoreAllMocks());
afterEach(() => editor?.destroy());

describe("where a link leads", () => {
  it("follows a notebook and a heading that were renamed", () => {
    const places = [place("m", "Old name", [["How we sampled", "a1"]])];
    expect(resolveLink(attrs({ headingId: "a1", heading: "Sampling" }), places, [{ id: "m", title: "Our methods" }])).toEqual({ words: "Our methods › How we sampled", state: "there", heading: true });
  });

  it("stays readable when the notebook is in the trash or gone, and says which", () => {
    expect(resolveLink(attrs(), [place("m", "Methods", [], true)], [])).toMatchObject({ words: "Methods", state: "trash" });
    expect(resolveLink(attrs({ heading: "Sampling" }), [], [])).toMatchObject({ words: "Methods › Sampling", state: "gone" });
  });

  it("still opens the notebook when the heading is gone, and says nothing is missing before it knows", () => {
    expect(resolveLink(attrs({ headingId: "a1", heading: "Sampling" }), [place("m", "Methods")], [{ id: "m", title: "Methods" }])).toEqual({ words: "Methods › Sampling", state: "there", heading: false });
    expect(resolveLink(attrs({ heading: "Sampling" }), null, null)).toEqual({ words: "Methods › Sampling", state: "there", heading: true });
  });
});

describe("linking while writing", () => {
  const places = [place("own", "Draft", [["Results", null]]), place("m", "Méthods", [["Sampling", "a1"], ["", null], ["Results by year", null]]), place("t", "Trash", [], true)];

  it("offers other notebooks, and headings of every one, but none in the trash", () => {
    expect(findLinks(places, "", "own").filter(({ heading }) => !heading).map(({ notebookId }) => notebookId)).toEqual(["m"]);
    expect(findLinks(places, "results", "own").map(({ notebookId, heading }) => [notebookId, heading?.at])).toEqual([["own", 0], ["m", 2]]);
    expect(findLinks(places, "methods samp", "own")).toMatchObject([{ notebookId: "m", heading: { text: "Sampling", at: 0 } }]);
    expect(findLinks(places, "trash", "own")).toEqual([]);
  });

  it("opens at two brackets, closes at the end of them, and puts the link in their place", () => {
    open(p(text("See [[meth")));
    editor.commands.setTextSelection(11);
    expect(openLink(editor)).toEqual({ query: "meth", from: 5, to: 11 });
    insertInline(editor, [link()], 5, 11);
    expect(editor.getJSON().content![0].content).toMatchObject([text("See "), link(), {}]);
    expect(openLink(editor)).toBeNull();
    open(p(text("[[a]] b")));
    editor.commands.setTextSelection(8);
    expect(openLink(editor)).toBeNull();
  });
});

describe("links in the writing", () => {
  it("are kept by copying, counted, and read in the sentence", () => {
    const doc = { type: "doc", content: [h("Aim", "a9"), p(text("As in "), link({ headingId: "a1", heading: "Sampling" }), text(" we did."))] };
    open(...doc.content);
    const html = editor.getHTML();
    editor.commands.setContent(html);
    expect(editor.getJSON()).toMatchObject(doc);
    expect(countWords(doc)).toBe(7);
    const cited = { type: "doc", content: [p(text("As in "), link({ heading: "Sampling" }), text(" we did "), { type: "citation", attrs: { paperId: "a" } }, text("."))] };
    expect(claimsIn(cited).sourced).toMatchObject([{ sentence: "As in Methods › Sampling we did." }]);
    expect(withLinksAsText(doc, () => "New name").content![1].content).toEqual([text("As in "), text("New name"), text(" we did.")]);
  });

  it("find a heading by its anchor, or else by its words", () => {
    open(p(text("x")), h("One"), h("Two", "a2"));
    expect(placeOfHeading(editor.state.doc, { headingId: "a2", heading: "Old" })).toBe(8);
    expect(placeOfHeading(editor.state.doc, { headingId: "zz", heading: "One" })).toBe(3);
    expect(placeOfHeading(editor.state.doc, { headingId: "zz", heading: "Gone" })).toBeNull();
  });
});

describe("giving a heading its anchor", () => {
  it("leaves a heading that has one, or that is another one by now", () => {
    const doc = { type: "doc", content: [h("One"), h("Two", "a2")] };
    expect(headingsIn(withAnchor(doc, { at: 0, text: "One" }, "new")!).map(({ anchor }) => anchor)).toEqual(["new", "a2"]);
    expect(withAnchor(doc, { at: 1, text: "Two" }, "new")).toBeNull();
    expect(withAnchor(doc, { at: 0, text: "Other" }, "new")).toBeNull();
  });

  it("does it in the writing that is open, where undo leaves it, and a link to a split heading goes to its first half", async () => {
    open(h("One two"));
    const stop = takeAnchors("m", editor);
    await anchorHeading("m", { at: 0, text: "One two" }, "new");
    stop();
    editor.commands.undo();
    editor.commands.setTextSelection(4);
    editor.commands.splitBlock();
    expect(headingsIn(editor.getJSON())[0].anchor).toBe("new");
    expect(placeOfHeading(editor.state.doc, { headingId: "new", heading: "One two" })).toBe(0);
  });

  it("saves it in a notebook that is not open as something that wasn't written", async () => {
    vi.spyOn(client, "notebook").mockResolvedValue({ content: { type: "doc", content: [h("One")] }, revision: 4 } as never);
    const save = vi.spyOn(client, "saveNotebook").mockResolvedValue({ revision: 5 } as never);
    await anchorHeading("m", { at: 0, text: "One" }, "new");
    expect(save).toHaveBeenCalledWith("m", { type: "doc", content: [h("One", "new")] }, 4, true);
  });
});
