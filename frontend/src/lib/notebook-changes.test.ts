import { getSchema, type JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";

import { differences } from "./notebook-changes";
import { notebookSchema } from "./notebook-schema";

const schema = getSchema(notebookSchema());
const doc = (...content: JSONContent[]) => schema.nodeFromJSON({ type: "doc", content });
const p = (...content: Array<string | JSONContent>) => ({ type: "paragraph", content: content.map((each) => (typeof each === "string" ? { type: "text", text: each } : each)) });
const cite = (page: number) => ({ type: "citation", attrs: { paperId: "a", page, work: { title: "T", authors: ["Ada Lee"], year: 2020 } } });

const seen = (old: ReturnType<typeof doc>, now: ReturnType<typeof doc>) =>
  differences(old, now).map(({ from, to, removed }) => [now.textBetween(from, to, "|"), removed]);

test("nothing is marked between the same writing", () => {
  expect(seen(doc(p("One."), p("Two.")), doc(p("One."), p("Two.")))).toEqual([]);
});

test("whole words that were added, removed and changed", () => {
  expect(seen(doc(p("The effect was large.")), doc(p("The effect was very large.")))).toEqual([["very ", ""]]);
  expect(seen(doc(p("The effect was very large.")), doc(p("The effect was large.")))).toEqual([["", "very"]]);
  expect(seen(doc(p("It was increased here.")), doc(p("It was decreased here.")))).toEqual([["decreased", "increased"]]);
});

test("what was taken out starts and ends where words do", () => {
  expect(seen(doc(p("It learns to undo noise one step at a time.")), doc(p("It learns to undo noise.")))).toEqual([["", "one step at a time"]]);
  expect(seen(doc(p("A diffusion model learns to undo noise one step at a time.")), doc(p("Diffusion learns to undo noise."))).at(-1)).toEqual(["", "one step at a time"]);
});

test("a paragraph that was deleted, and one that was added", () => {
  const [a, b, c] = [p("First one."), p("Second one."), p("Third one.")];
  expect(seen(doc(a, b, c), doc(a, c))).toEqual([["", "Second one."]]);
  expect(seen(doc(a, c), doc(a, b, c))).toEqual([["Second one.", ""]]);
});

test("changes far apart in a long notebook leave what is between them alone", () => {
  const middle = Array.from({ length: 300 }, (_, i) => p(`Paragraph ${i} says something of its own, number ${i * 7}.`));
  expect(seen(doc(p("Start here."), ...middle, p("End here.")), doc(p("Begin here."), ...middle, p("Finish here.")))).toEqual([
    ["Begin", "Start"],
    ["Finish", "End"],
  ]);
});

test("a citation that leads to another page is a change", () => {
  const changes = differences(doc(p("So it is ", cite(2), ".")), doc(p("So it is ", cite(3), ".")));
  expect(changes).toHaveLength(1);
  expect(changes[0].removed).toBe("(Lee, 2020, p. 2)");
});
