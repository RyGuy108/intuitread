import { describe, expect, test } from "vitest";

import type { ListMessage, ProposedStep } from "./api";
import { changeLinks, partsOf, ticked, undoableChanges } from "./changes";

const line = (folder_id: string | null) => ({ text: "", titles: [], folder_id, map_id: null });

test("each folder is linked once, on its last line", () => {
  expect(changeLinks([line("a"), line("a"), line(null)], "")).toEqual([null, "/?folder=a", null]);
});

test("the page the reader is on is not linked", () => {
  expect(changeLinks([line("a"), line("b")], "folders/b")).toEqual(["/?folder=a", null]);
});

test("only changes that can still be undone are offered, the latest first", () => {
  const now = Date.parse("2026-12-31T00:00:00Z");
  const turn = (asked: string, day: string, changes?: object) =>
    [
      { role: "user", content: asked, extra: {} },
      { role: "assistant", content: "", created_at: `2026-${day}T00:00:00Z`, extra: { changes } },
    ] as unknown as ListMessage[];
  const messages = [
    ...turn("long ago", "11-20", { can_undo: true, undone: false }),
    ...turn("sort", "12-10", { can_undo: true, undone: false }),
    ...turn("undone", "12-11", { can_undo: true, undone: true }),
    ...turn("nothing done", "12-12", { can_undo: false, undone: false }),
    ...turn("a question", "12-13"),
    ...turn("delete", "12-14", { can_undo: true, undone: false }),
  ];
  expect(undoableChanges(messages, now).map(({ asked }) => asked)).toEqual(["delete", "sort"]);
});

describe("ticking proposed changes", () => {
  const step = (id: string, needs: string[] = [], items: string[] = []): ProposedStep => ({
    id,
    text: "",
    needs,
    items: items.map((item) => ({ id: item, title: "", where: "" })),
  });
  // A folder, one in it, a paper for each, and a paper marked as read.
  const steps = [step("1"), step("2", ["1"]), step("3", ["1"], ["3.1", "3.2"]), step("4", ["2"], ["4.1"]), step("5", [], ["5.1"])];
  const all = new Set(steps.flatMap(partsOf));

  test("without its folder nothing goes into it", () => {
    expect([...ticked(steps, all, ["1"], false)]).toEqual(["5.1"]);
    expect([...ticked(steps, all, ["2"], false)]).toEqual(["1", "3.1", "3.2", "5.1"]);
  });

  test("one paper can be left out", () => {
    expect([...ticked(steps, all, ["3.1"], false)]).toEqual(["1", "2", "3.2", "4.1", "5.1"]);
  });

  test("a paper brings the folders it goes into", () => {
    expect([...ticked(steps, new Set(), ["4.1"], true)].sort()).toEqual(["1", "2", "4.1"]);
  });
});
