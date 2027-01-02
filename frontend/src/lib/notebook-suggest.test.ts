// @vitest-environment jsdom
import { Editor, type JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { moveSection, stepOf } from "./notebook-sections";
import { countWords, notebookSchema } from "./notebook-schema";
import { accepted, changesIn, settle } from "./notebook-suggest";
import { copyFormat, curlyQuotes, pasteFormat } from "./notebook-typing";
import { wordsBySection } from "./notebook-writing-tools";

const p = (words: string, marks: JSONContent["marks"] = []): JSONContent => ({ type: "paragraph", content: words ? [{ type: "text", text: words, marks }] : [] });
const h = (level: number, words: string, limit = 0): JSONContent => ({ type: "heading", attrs: { level, limit }, content: [{ type: "text", text: words }] });
let editor: Editor;
function open(...content: JSONContent[]): Editor {
  editor?.destroy();
  return (editor = new Editor({ extensions: notebookSchema(), content: { type: "doc", content } }));
}
afterEach(() => editor?.destroy());

/** As the browser hands it over, a letter at a time. */
function type(words: string): void {
  for (const letter of words) {
    const { from, to } = editor.state.selection;
    if (!editor.view.someProp("handleTextInput", (handle) => handle(editor.view, from, to, letter, () => editor.state.tr))) editor.view.dispatch(editor.state.tr.insertText(letter));
  }
}
const remove = (from: number, to: number) => editor.view.dispatch(editor.state.tr.delete(from, to));
const caret = (at: number) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
/** "a [-b-][+c+]" */
const shown = () => {
  const lines: string[] = [];
  editor.state.doc.descendants((node) => {
    if (!node.isTextblock) return true;
    let line = "";
    node.forEach((each) => {
      const words = each.isText ? each.text! : "*";
      const names = each.marks.map(({ type }) => type.name);
      line += names.includes("suggestAdd") ? `[+${words}+]` : names.includes("suggestDelete") ? `[-${words}-]` : words;
    });
    lines.push(line);
    return false;
  });
  return lines.join(" / ");
};

describe("suggested edits", () => {
  beforeEach(() => curlyQuotes.set(true));

  it("mark what is typed, and keep what is deleted", () => {
    open(p("It was very good."));
    editor.commands.setSuggesting(true);
    caret(8);
    type("not ");
    expect(shown()).toBe("It was [+not +]very good.");
    editor.view.dispatch(closeHistory(editor.state.tr)); // as after a pause
    remove(12, 17);
    expect(shown()).toBe("It was [+not +][-very -]good.");
    editor.commands.undo();
    expect(shown()).toBe("It was [+not +]very good.");
  });

  it("let a suggestion be taken back by deleting it", () => {
    open(p("One two"));
    editor.commands.setSuggesting(true);
    caret(4);
    type("xy");
    remove(5, 6);
    expect(shown()).toBe("One[+x+] two");
    remove(4, 5);
    expect(shown()).toBe("One two");
  });

  it("step backwards over the letters that are deleted one by one", () => {
    open(p("abcd"));
    editor.commands.setSuggesting(true);
    caret(4);
    remove(3, 4);
    expect(editor.state.selection.from).toBe(3);
    remove(2, 3);
    expect([shown(), editor.state.selection.from]).toEqual(["a[-bc-]d", 2]);
    // Forwards, the caret goes past them.
    caret(4);
    remove(4, 5);
    expect([shown(), editor.state.selection.from]).toEqual(["a[-bcd-]", 5]);
  });

  it("replace selected words, and keep paragraphs that are deleted over", () => {
    open(p("The old way"), p("goes on here"));
    editor.commands.setSuggesting(true);
    editor.commands.setTextSelection({ from: 5, to: 8 });
    editor.view.dispatch(editor.state.tr.insertText("new"));
    expect(shown()).toBe("The [-old-][+new+] way / goes on here");
    remove(12, 21);
    expect(shown()).toMatch(/^The \[-old-\]\[\+new\+\] \[-way-\] \/ \[-g.*-\].*here$/);
    settle(editor, changesIn(editor.state.doc), false);
    expect(shown()).toBe("The old way / goes on here");
  });

  it("are accepted or rejected, one or all, in one step of undo", () => {
    open(p("keep gone"), p("all"));
    editor.commands.setSuggesting(true);
    remove(6, 10);
    remove(12, 15);
    const before = shown();
    expect(before).toBe("keep [-gone-] / [-all-]");
    settle(editor, changesIn(editor.state.doc), true);
    expect(shown()).toBe("keep ");
    editor.commands.undo();
    expect(shown()).toBe(before);
    settle(editor, changesIn(editor.state.doc).slice(0, 1), false);
    expect(shown()).toBe("keep gone / [-all-]");
  });

  it("work in code, and with the quotes that are turned as they are typed", () => {
    open(p("call x", [{ type: "code" }]));
    editor.commands.setSuggesting(true);
    remove(6, 7);
    expect(shown()).toBe("call [-x-]");
    open(p("say "));
    editor.commands.setSuggesting(true);
    caret(5);
    type('"yes"');
    expect(shown()).toBe("say [+“yes”+]");
  });

  it("are not made of undoing, nor left on words typed amid them", () => {
    open(p("abc"));
    editor.commands.setSuggesting(true);
    remove(1, 4);
    editor.commands.setSuggesting(false);
    caret(2);
    type("Z");
    expect(shown()).toBe("[-a-]Z[-bc-]");
  });

  it("are left out of counts and files", () => {
    open(p("one two three"), p("gone"));
    editor.commands.setSuggesting(true);
    remove(5, 9);
    remove(16, 20);
    const doc = editor.getJSON();
    expect(countWords(doc)).toBe(2);
    expect(JSON.stringify(accepted(doc))).not.toMatch(/two|gone/);
    expect(accepted(doc).content).toHaveLength(1);
    expect(JSON.stringify(accepted(doc, { words: true }))).toMatch(/two.*gone/);
  });
});

describe("typing", () => {
  const typed = (words: string) => {
    open(p(""));
    caret(1);
    type(words);
    return editor.state.doc.textContent;
  };
  it("turns quotes, dashes and dots, where that is wanted", () => {
    curlyQuotes.set(true);
    expect(typed(`"It's 'so'" (1990--2000) a---b wait...`)).toBe("“It’s ‘so’” (1990–2000) a—b wait…");
    curlyQuotes.set(false);
    expect(typed(`"It's" a--b...`)).toBe(`"It's" a--b...`);
    curlyQuotes.set(true);
  });

  it("leaves three dashes on a line of their own a dividing line", () => {
    typed("---");
    expect(editor.state.doc.firstChild!.type.name).toBe("horizontalRule");
  });

  it("carries the looks of words and lines to others", () => {
    open({ type: "heading", attrs: { level: 2, align: "center" }, content: [{ type: "text", text: "Head", marks: [{ type: "italic" }] }] }, p("plain", [{ type: "bold" }]), p("half here"));
    caret(3);
    copyFormat(editor);
    editor.commands.setTextSelection({ from: 7, to: 12 });
    pasteFormat(editor);
    const [, second] = editor.getJSON().content!;
    expect([second.type, second.attrs!.level, second.attrs!.align, second.content![0].marks!.map(({ type }) => type)]).toEqual(["heading", 2, "center", ["italic"]]);
    editor.commands.setTextSelection({ from: 14, to: 18 });
    pasteFormat(editor);
    const third = editor.getJSON().content![2];
    expect([third.type, third.content!.map((each) => [(each as JSONContent).text, !!each.marks])]).toEqual(["paragraph", [["half", true], [" here", false]]]);
  });
});

describe("sections", () => {
  const words = () => editor.state.doc.content.content.map(({ textContent }) => textContent).join(" ");
  const at = (heading: string) => {
    let found = -1;
    editor.state.doc.forEach((node, pos) => void (node.textContent === heading && (found = pos)));
    return found;
  };
  it("move with all that is in them", () => {
    open(h(1, "A"), p("a"), h(2, "A1"), p("a1"), h(1, "B"), p("b"));
    expect(moveSection(editor, at("A"), editor.state.doc.content.size)).toBe(true);
    expect(words()).toBe("B b A a A1 a1");
    editor.commands.undo();
    expect(words()).toBe("A a A1 a1 B b");
    // Not into itself.
    expect(moveSection(editor, at("A"), at("A1"))).toBe(false);
    expect(stepOf(editor.state.doc, at("A"), true)).toBe(editor.state.doc.content.size);
    expect(stepOf(editor.state.doc, at("B"), false)).toBe(at("A"));
    expect(stepOf(editor.state.doc, at("A"), false)).toBeNull();
  });

  it("have limits that are kept with their headings", () => {
    const doc = { type: "doc", content: [p("before"), h(1, "Abstract", 150), p("two words")] };
    expect(wordsBySection(doc).sections).toMatchObject([{ block: -1, limit: 0 }, { title: "Abstract", words: 2, limit: 150, block: 1 }]);
    open(...doc.content);
    const html = editor.getHTML();
    editor.commands.setContent(html);
    expect(editor.getJSON().content![1].attrs!.limit).toBe(150);
  });
});
