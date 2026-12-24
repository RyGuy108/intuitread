import { expect, test } from "vitest";

import type { Term } from "./api";
import { findTerms, linkTerms, mergeTerms, namesOf, pickedTerm } from "./terms";

const term = (name: string, meaning = "m"): Term => ({ term: name, meaning });
const words = (text: string, terms: Term[]) => findTerms(text, terms).map(({ start, end }) => text.slice(start, end));

test("a term goes by its name and its abbreviation", () => {
  expect(namesOf("Byte-pair encoding (BPE)")).toEqual(["Byte-pair encoding", "BPE"]);
  expect(namesOf("**Attention**")).toEqual(["Attention"]);
  expect(namesOf("$O(n)$ cost")).toEqual([]);
});

test("the first use of each term is found, whatever its ending, case or hyphens", () => {
  expect(words("Tokens are split. Each token counts.", [term("token")])).toEqual(["Tokens"]);
  expect(words("The feed forward network", [term("Feed-forward network")])).toEqual(["feed forward network"]);
  expect(words("It uses BPE.", [term("byte-pair encoding (BPE)")])).toEqual(["BPE"]);
});

test("only whole words count, and capitals matter in an abbreviation", () => {
  expect(words("tokenizer", [term("token")])).toEqual([]);
  expect(words("It will aid them, as AID does.", [term("AID")])).toEqual(["AID"]);
});

test("the longer of two overlapping terms wins", () => {
  expect(words("Multi-head attention uses attention.", [term("attention"), term("multi-head attention")])).toEqual([
    "Multi-head attention",
    "attention",
  ]);
});

test("a name with symbols of its own is no pattern", () => {
  expect(words("C++ (fast)", [term("C++")])).toEqual(["C++"]);
  expect(() => words("a(b", [term("a(b")])).not.toThrow();
});

test("links go into prose only, once for the whole text", () => {
  const tree = {
    type: "root",
    children: [
      { type: "heading", children: [{ type: "text", value: "Attention" }] },
      {
        type: "paragraph",
        children: [
          { type: "inlineCode", value: "attention" },
          { type: "strong", children: [{ type: "text", value: "The attention step" }] },
          { type: "text", value: " and attention again" },
        ],
      },
    ],
  };
  linkTerms([term("Attention")])()(tree);
  const [heading, paragraph] = tree.children;
  expect(heading.children).toEqual([{ type: "text", value: "Attention" }]);
  expect(paragraph.children[1]).toEqual({
    type: "strong",
    children: [
      { type: "text", value: "The " },
      { type: "link", url: "term:0", children: [{ type: "text", value: "attention" }] },
      { type: "text", value: " step" },
    ],
  });
  expect(paragraph.children[2]).toEqual({ type: "text", value: " and attention again" });
});

test("lists are joined without repeating a term under its other name", () => {
  const joined = mergeTerms([term("BPE", "first")], [term("Byte-pair encoding (BPE)", "second"), term("BLEU")]);
  expect(joined.map((t) => t.meaning)).toEqual(["first", "m"]);
});

test("a selection is looked up when it is a term and not a passage", () => {
  expect(pickedTerm("  “label\n smoothing”, ")).toBe("label smoothing");
  expect(pickedTerm("42")).toBeNull();
  expect(pickedTerm("x")).toBeNull();
  expect(pickedTerm("one two three four five six seven eight nine ten eleven")).toBeNull();
});
