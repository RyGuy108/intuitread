import { expect, test } from "vitest";

import type { ListMessage } from "./api";
import { changeLinks, undoableChanges } from "./changes";

const line = (folder_id: string | null, map_id: string | null = null) => ({ text: "", titles: [], folder_id, map_id });

test("each folder and map is linked once, on its last line", () => {
  expect(changeLinks([line("a"), line("a"), line(null), line(null, "m")], "")).toEqual([
    null,
    "/?folder=a",
    null,
    "/?map=m",
  ]);
});

test("the page the reader is on is not linked", () => {
  expect(changeLinks([line("a"), line(null, "m")], "reading-maps/m")).toEqual(["/?folder=a", null]);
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
