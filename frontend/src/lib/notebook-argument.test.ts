// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";

import { addToOutline, outlineNear, setFolded, turnIntoHeadings, withoutOutlines, type Side } from "./notebook-argument";
import { citationsIn, NO_CITATIONS } from "./notebook-citations";
import { clipNodes, type Clip } from "./notebook-clips";
import { insertClip, insertOutline } from "./notebook-edit";
import { toHtml, toMarkdown } from "./notebook-export";
import { countWords, eachNode, notebookSchema, usedNotes } from "./notebook-schema";

const work = { title: "First", authors: ["Ada Lovelace"], year: 2020, venue: null, doi: null, arxiv_id: null, source_url: null };
const passage = (n: number, note = ""): Clip => ({ type: "passage", paperId: "a", page: n, pageEnd: null, quote: `Quote ${n}.`, color: null, noteId: `n${n}`, noteKind: "highlight", work, note });
const margin = (n: number): Clip => ({ type: "margin", paperId: "a", page: n, text: `My thought ${n}.`, noteId: `n${n}`, work });
const line = (words = ""): JSONContent => ({ type: "paragraph", ...(words ? { content: [{ type: "text", text: words }] } : {}) });

const wordsOf = (content: JSONContent[] = []) => content.map(({ text }) => text ?? "").join("");

let editor: Editor;
function open(...content: JSONContent[]): Editor {
  editor?.destroy();
  return (editor = new Editor({ extensions: notebookSchema(), content: { type: "doc", content } }));
}
afterEach(() => editor?.destroy());

const at = () => outlineNear(editor.state.doc, 0)!.pos;
const add = (clip: Clip, side: Side) => addToOutline(editor, at(), side, clipNodes(clip));
const key = (name: string) => editor.view.someProp("handleKeyDown", (handle) => handle(editor.view, new KeyboardEvent("keydown", { key: name })));
/** The groups, each with the quotes or words in it. */
const groups = () => {
  const found: Record<string, string[]> = {};
  const argument = editor.state.doc.nodeAt(at())!;
  argument.children.slice(1).forEach((group) => (found[group.attrs.side as string] = group.children.map((each) => String(each.attrs.quote ?? each.textContent))));
  return found;
};
const caretIn = (words: string) => {
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === words) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 1)));
  });
};
function five() {
  open(line("Before."), line());
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  insertOutline(editor);
  editor.commands.insertContent("Noise helps");
  add(passage(1, "What I think."), "unsure");
  add(passage(2), "supports");
  add(passage(3), "disagrees");
  add(margin(4), "supports");
  add(passage(5), "supports");
}

describe("an argument outline", () => {
  it("starts at its claim, with no groups", () => {
    open(line());
    insertOutline(editor);
    expect(groups()).toEqual({});
    editor.commands.insertContent("Noise helps");
    expect(outlineNear(editor.state.doc, 0)).toEqual({ pos: 0, claim: "Noise helps" });
  });

  it("is built from five notes, made into headings and brought back in one step", () => {
    five();
    expect(Object.entries(groups())).toEqual([
      ["supports", ["Quote 2.", "My thought 4 .", "Quote 5."]],
      ["disagrees", ["Quote 3."]],
      ["unsure", ["Quote 1.", "What I think."]],
    ]);
    const before = editor.getJSON();
    const cited = citationsIn(before);
    expect(cited.map((each) => [each.paperId, each.page])).toEqual([["a", 2], ["a", 4], ["a", 5], ["a", 3], ["a", 1]]);

    turnIntoHeadings(editor, at());
    const after = editor.getJSON();
    expect(after.content!.filter(({ type }) => type === "heading").map(({ attrs, content }) => [attrs!.level, wordsOf(content)])).toEqual([
      [1, "Noise helps"],
      [2, "Supports"],
      [2, "Disagrees"],
      [2, "Unsure"],
    ]);
    expect(citationsIn(after)).toEqual(cited);
    expect(usedNotes(after)).toEqual(new Set(["n1", "n2", "n3", "n4", "n5"]));
    // Nothing is written that was not there: only the names of the three groups are words now.
    expect(countWords(after)).toBe(countWords(before) + 3);

    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
    editor.commands.redo();
    expect(editor.getJSON()).toEqual(after);
  });

  it("stands below the heading before it", () => {
    open({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Part" }] }, { type: "argument", content: [line("Claim")] }, line());
    add(passage(1), "supports");
    turnIntoHeadings(editor, at());
    expect(editor.getJSON().content!.filter(({ type }) => type === "heading").map(({ attrs }) => attrs!.level)).toEqual([1, 2, 3]);
  });

  it("drops a group with its last note, and undo brings both back", () => {
    five();
    const before = editor.getJSON();
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.quote === "Quote 3.") editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    });
    editor.commands.deleteSelection();
    expect(Object.keys(groups())).toEqual(["supports", "unsure"]);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  });

  it("moves a note to another side", () => {
    five();
    let from = 0;
    editor.state.doc.descendants((node, pos) => void (node.attrs.quote === "Quote 3." && (from = pos)));
    addToOutline(editor, at(), "supports", clipNodes(passage(3)), { cut: { from, to: from + 1 } });
    expect(groups().supports).toEqual(["Quote 2.", "My thought 4 .", "Quote 5.", "Quote 3."]);
    expect(groups().disagrees).toBeUndefined();
  });

  it("takes a note that is inserted while the writer is in it", () => {
    five();
    caretIn("What I think.");
    insertClip(editor, passage(6), []);
    expect(groups().unsure).toEqual(["Quote 1.", "What I think.", "Quote 6."]);
    caretIn("Noise helps");
    insertClip(editor, passage(7), []);
    expect(groups().unsure.at(-1)).toBe("Quote 7.");
  });

  it("is left with Enter, and goes with Backspace when nothing is in it", () => {
    open(line());
    insertOutline(editor);
    key("Backspace");
    expect(editor.getJSON().content![0].type).toBe("paragraph");
    insertOutline(editor);
    editor.commands.insertContent("Claim");
    key("Backspace");
    expect(outlineNear(editor.state.doc, 0)!.claim).toBe("Claim");
    key("Enter");
    editor.commands.insertContent("Below");
    expect(editor.getJSON().content!.map((node) => [node.type, wordsOf(node.content)])).toEqual([["argument", ""], ["paragraph", "Below"]]);
  });

  it("opens when the caret comes to a note that is folded away", () => {
    five();
    caretIn("What I think.");
    setFolded(editor, at(), true);
    expect(editor.state.doc.nodeAt(at())!.attrs.folded).toBe(true);
    expect(editor.state.selection.$from.parent.textContent).toBe("Noise helps");
    caretIn("What I think.");
    expect(editor.state.doc.nodeAt(at())!.attrs.folded).toBe(false);
  });

  it("survives a copy, and never gets into a list", () => {
    five();
    setFolded(editor, at(), true);
    const argument = editor.getJSON().content!.find(({ type }) => type === "argument");
    const html = editor.getHTML();
    open();
    editor.commands.setContent(html);
    expect(editor.getJSON().content!.find(({ type }) => type === "argument")).toEqual(argument);
    open({ type: "bulletList", content: [{ type: "listItem", content: [line("item")] }] });
    caretIn("item");
    insertOutline(editor);
    expect(editor.getJSON().content!.map(({ type }) => type)).toEqual(["bulletList", "argument", "paragraph"]);
  });
});

describe("an outline in a file", () => {
  const source = () => ({ title: "", doc: withoutOutlines(editor.getJSON()), cites: NO_CITATIONS, works: new Map(), pictures: new Map() });
  it("is the claim in bold and its groups by name, with every page", () => {
    five();
    setFolded(editor, at(), true);
    expect(toMarkdown(source()).split("\n\n").map((each) => each.trim())).toEqual([
      "Before.",
      "**Noise helps**",
      "*Supports*",
      "> “Quote 2.” (Lovelace, 2020, p. 2)",
      "My thought 4 (Lovelace, 2020, p. 4).",
      "> “Quote 5.” (Lovelace, 2020, p. 5)",
      "*Disagrees*",
      "> “Quote 3.” (Lovelace, 2020, p. 3)",
      "*Unsure*",
      "> “Quote 1.” (Lovelace, 2020, p. 1)",
      "What I think.",
    ]);
    expect(toHtml(source())).toContain("<p><strong>Noise helps</strong></p><p><em>Supports</em></p><blockquote");
  });

  it("leaves a document without one as it is", () => {
    open(line("One"), line("Two"));
    expect(withoutOutlines(editor.getJSON())).toEqual(editor.getJSON());
    expect([...eachNode(editor.getJSON())].length).toBe(5);
  });
});
