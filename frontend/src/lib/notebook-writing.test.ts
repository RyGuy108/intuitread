// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";

import { findInserts } from "@/components/notebook-insert";

import { citationNode } from "./notebook-clips";
import { citeSentence, insertBlocks, moveBlock, openSlash, sentenceAt } from "./notebook-edit";
import { Find, find, findIn, findNext, findState, replaceAll, replaceOne, stopFinding } from "./notebook-find";
import { pastedPictures, sizeWithin } from "./notebook-images";
import { outlineOf, sectionAt } from "./notebook-outline";
import { listsFromWord } from "./notebook-paste";
import { notebookSchema } from "./notebook-schema";

const text = (words: string, ...marks: string[]): JSONContent => ({ type: "text", text: words, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const h = (level: number, words: string): JSONContent => ({ type: "heading", attrs: { level }, content: words ? [text(words)] : [] });
const image = (imageId: string): JSONContent => ({ type: "image", attrs: { imageId, caption: "" } });

let editor: Editor;
function open(...content: JSONContent[]): Editor {
  editor?.destroy(); // One left behind would still act on its last change after the test is over.
  return (editor = new Editor({ extensions: [...notebookSchema(), Find], content: { type: "doc", content } }));
}
afterEach(() => editor?.destroy());
const wordsOf = (index: number) => editor.state.doc.child(index).textContent;
const kinds = () => editor.getJSON().content!.map((node) => node.type);

describe("find and replace", () => {
  it("finds words across formatting, in any case, and with either kind of quotes", () => {
    open(p(text("Sparse "), text("atten", "bold"), text("tion is the reader’s ATTENTION.")));
    expect(findIn(editor.state.doc, "attention")).toHaveLength(2);
    expect(findIn(editor.state.doc, "attention", true)).toHaveLength(1);
    expect(findIn(editor.state.doc, "reader's")).toHaveLength(1);
    expect(findIn(editor.state.doc, "a.t")).toHaveLength(0);
  });

  it("starts where the writer is, and goes round", () => {
    open(p(text("one one one")));
    find(editor, "one", false, 4);
    expect(findState(editor.state).at).toBe(1);
    findNext(editor, 1);
    findNext(editor, 1);
    expect(findState(editor.state).at).toBe(0);
    findNext(editor, -1);
    expect(findState(editor.state).at).toBe(2);
    stopFinding(editor);
    expect(findState(editor.state).found).toEqual([]);
  });

  it("replaces one and goes to the next, keeping how the words look", () => {
    open(p(text("cat", "bold"), text(" and cat")));
    find(editor, "cat", false, 0);
    replaceOne(editor, "category");
    expect(editor.getJSON().content![0].content![0]).toEqual(text("category", "bold"));
    expect(findState(editor.state).at).toBe(1); // not the one inside what was just put in
    replaceOne(editor, "");
    expect(editor.getText()).toBe("category and ");
  });

  it("replaces all in one step to undo, but never a paper's words", () => {
    open(p(text("cat, cat")), { type: "passage", attrs: { paperId: "a", quote: "The cat sat." } }, p(text("cat")));
    find(editor, "cat", false, 0);
    expect(findState(editor.state).found).toHaveLength(4);
    expect(replaceAll(editor, "$& dog")).toBe(3);
    expect(wordsOf(0)).toBe("$& dog, $& dog");
    expect(editor.getJSON().content![1].attrs!.quote).toBe("The cat sat.");
    editor.commands.undo();
    expect(wordsOf(0)).toBe("cat, cat");
  });
});

describe("the outline", () => {
  it("nests headings by those above them and leaves out empty ones", () => {
    open(h(1, "Start"), h(3, "Detail"), h(2, "Part"), h(2, ""), p(text("x")), h(1, "End"));
    expect(outlineOf(editor.state.doc).map(({ text, depth }) => [text, depth])).toEqual([["Start", 0], ["Detail", 1], ["Part", 1], ["End", 0]]);
  });
  it("knows the section at the top of the view", () => {
    expect(sectionAt([60, 300], 50)).toBe(-1);
    expect(sectionAt([-400, 20, 300], 50)).toBe(1);
  });
});

describe("pictures", () => {
  it("go after the paragraph being written, in order, or in place of an empty one", () => {
    open(p(text("Before")), p(text("After")));
    insertBlocks(editor, [image("a"), image("b")], 3);
    expect(kinds()).toEqual(["paragraph", "image", "image", "paragraph"]);
    open(p());
    insertBlocks(editor, [image("a")], 1);
    expect(kinds()).toEqual(["image", "paragraph"]);
  });

  it("leave the caret of someone who went on writing", () => {
    open(p(text("First")), p(text("Second")));
    editor.commands.setTextSelection(10);
    insertBlocks(editor, [image("a")], 3, { stay: true });
    const { $from } = editor.state.selection;
    expect([$from.parent.textContent, $from.parentOffset]).toEqual(["Second", 2]);
  });

  it("are not pasted when it is words that were copied", () => {
    const file = new File(["x"], "a.png", { type: "image/png" });
    const clipboard = (html: string, ...files: File[]) => ({ files, getData: () => html }) as unknown as DataTransfer;
    expect(pastedPictures(clipboard("", file))).toEqual([file]);
    expect(pastedPictures(clipboard('<img src="https://example.org/a.png">', file))).toEqual([file]);
    expect(pastedPictures(clipboard("<table><tr><td>12</td></tr></table>", file))).toEqual([]);
    expect(pastedPictures(clipboard("", new File(["x"], "a.pdf", { type: "application/pdf" })))).toEqual([]);
  });

  it("stay between a tenth of the writing and all of it", () => {
    expect([sizeWithin(3), sizeWithin(44.6), sizeWithin(180)]).toEqual([10, 45, 100]);
  });
});

describe("what is kept in a copy", () => {
  it("brings pictures, captions and raised letters back as they were", () => {
    const table = { type: "table", attrs: { caption: "Scores" }, content: [{ type: "tableRow", content: [{ type: "tableCell", content: [p(text("1"))] }] }] };
    open(p(text("x"), text("2", "superscript"), text("i", "subscript")), { ...image("a"), attrs: { imageId: "a", caption: "Setup", size: 40, width: 800, height: 600 } }, table, p());
    const before = editor.getJSON();
    const html = editor.getHTML();
    editor.commands.setContent(html);
    expect(editor.getJSON()).toEqual(before);
  });

  it("does not turn a caption from elsewhere into a cell", () => {
    open(p());
    editor.commands.setContent("<table><caption>Theirs</caption><tr><td>1</td></tr></table>");
    expect(editor.getJSON().content![0].content).toHaveLength(1);
    expect(editor.getText()).not.toContain("Theirs");
  });
});

describe("lists pasted from Word", () => {
  const item = (words: string, marker: string, level = 1) =>
    `<p class=MsoListParagraph style='margin-left:.5in;mso-list:l0 level${level} lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span>&nbsp;&nbsp; </span></span></span><![endif]>${words}</p>`;

  it("become lists, nested as they were", () => {
    open(p());
    editor.commands.setContent(listsFromWord(`<p>Before</p>${item("One", "·")}${item("Within", "o", 2)}${item("Two", "·")}<p>After</p>${item("First", "1.")}${item("Second", "2.")}`));
    const [before, bullets, after, numbers] = (editor.getJSON() as JSONContent).content!;
    expect([before.type, bullets.type, after.type, numbers.type]).toEqual(["paragraph", "bulletList", "paragraph", "orderedList"]);
    expect(bullets.content).toHaveLength(2);
    expect(bullets.content![0].content!.map((node) => node.type)).toEqual(["paragraph", "bulletList"]);
    expect(numbers.content).toHaveLength(2);
    expect(editor.getText()).not.toMatch(/·|1\./);
  });

  it("leave anything else as it is", () => {
    const html = "<p>Plain <b>words</b></p>";
    expect(listsFromWord(html)).toBe(html);
  });
});

describe("adding with a slash", () => {
  const typed = (words: string) => {
    open(p(text(words)));
    editor.commands.setTextSelection(words.length + 1);
    return openSlash(editor)?.query ?? null;
  };
  it("opens at the start of a line or after a space, and not within words, dates and addresses", () => {
    expect(["/", "/head", "See /tab"].map(typed)).toEqual(["", "head", "tab"]);
    expect(["and/or", "1/2", "a / b", "https://x", "/1"].map(typed)).toEqual([null, null, null, null, null]);
  });

  it("is only a slash in code", () => {
    open({ type: "codeBlock", content: [text("/usr")] });
    editor.commands.setTextSelection(5);
    expect(openSlash(editor)).toBeNull();
  });

  it("finds by the name first, and by other words for it", () => {
    expect(findInserts("h2").map((each) => each.key)).toEqual(["h2"]);
    expect(findInserts("num")[0].key).toBe("numbers");
    expect(findInserts("image")[0].key).toBe("picture");
    expect(findInserts("latex")[0].key).toBe("equation");
    expect(findInserts("that lines")).toEqual([]);
  });
});

describe("moving a block", () => {
  it("swaps it with its neighbour, and stops at the ends", () => {
    open(h(1, "One"), p(text("Two")), p(text("Three")));
    expect(moveBlock(editor, 0, -1)).toBe(false);
    expect(moveBlock(editor, 0, 1)).toBe(true);
    expect([wordsOf(0), wordsOf(1), wordsOf(2)]).toEqual(["Two", "One", "Three"]);
    expect(moveBlock(editor, editor.state.doc.child(0).nodeSize, -1)).toBe(true);
    expect(kinds()).toEqual(["heading", "paragraph", "paragraph"]);
  });
});

describe("finding a source for a sentence", () => {
  const cite = (paperId: string) => citationNode({ paperId, page: 2 });
  /** The line, with each citation as [paper]. */
  const line = (index: number) => {
    let words = "";
    editor.state.doc.child(index).forEach((node) => (words += node.isText ? node.text : node.type.name === "citation" ? `[${node.attrs.paperId}]` : "|"));
    return words;
  };
  const caretAfter = (words: string) => {
    let at = 0;
    editor.state.doc.descendants((node, pos) => {
      const index = node.isText ? node.text!.indexOf(words) : -1;
      if (index >= 0) at = pos + index + words.length;
    });
    editor.commands.setTextSelection(at);
  };

  it("takes the sentence the caret is in, across formatting and past what it cites", () => {
    open(p(text("One came first. The "), text("second", "bold"), text(" holds "), cite("a"), text(" too. A third.")));
    caretAfter("The ");
    expect(sentenceAt(editor)?.text).toBe("The second holds too.");
    caretAfter("One");
    expect(sentenceAt(editor)?.text).toBe("One came first.");
  });

  it("takes the words selected, and nothing where there are none or in code", () => {
    open(p(text("Readers who write remember more.")), p(), { type: "codeBlock", content: [text("let a = one")] });
    editor.commands.setTextSelection({ from: 9, to: 18 });
    expect(sentenceAt(editor)).toEqual({ text: "who write", end: 18 });
    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
    expect(sentenceAt(editor)).toBeNull();
    editor.commands.setTextSelection(editor.state.doc.content.size - 3);
    expect(sentenceAt(editor)).toBeNull();
  });

  it("cites before the full stop, after what is cited there, and leaves the caret where the writer goes on", () => {
    open(p(text("It holds. It fails.")));
    caretAfter("It holds.");
    editor.commands.insertContent(" Now");
    const caret = () => editor.state.doc.textBetween(0, editor.state.selection.from, "", (node) => (node.type.name === "citation" ? "[]" : ""));
    citeSentence(editor, cite("a"), 10);
    expect(line(0)).toBe("It holds [a]. Now It fails.");
    citeSentence(editor, cite("b"), 12);
    expect(line(0)).toBe("It holds [a] [b]. Now It fails.");
    expect(caret()).toBe("It holds [] []. Now");
  });

  it("cites at the end of a sentence that has no full stop yet", () => {
    open(p(text("It holds")), p(text("Next.")));
    citeSentence(editor, cite("a"), 9);
    citeSentence(editor, cite("b"), 9);
    expect(line(0).trim()).toBe("It holds [a] [b]");
    expect(line(1)).toBe("Next.");
  });

  it("is in the list that opens at a slash", () => {
    expect(findInserts("source").map((each) => each.key)).toContain("source");
  });
});
