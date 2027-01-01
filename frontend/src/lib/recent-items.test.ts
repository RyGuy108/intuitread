import { expect, it } from "vitest";

import type { NotebookSummary, PaperSummary } from "./api";
import { recentItems } from "./recent-items";

it("puts papers and notebooks in the order they were last used", () => {
  const paper = (id: string, last_opened_at: string | null, created_at: string) => ({ id, last_opened_at, created_at }) as PaperSummary;
  const items = recentItems(
    [paper("old", "2026-01-02T00:00:00Z", "2026-01-01T00:00:00Z"), paper("added", null, "2026-01-05T00:00:00Z")],
    [{ id: "log", updated_at: "2026-01-04T00:00:00Z" } as NotebookSummary],
  );
  expect(items.map(({ id, opened }) => [id, opened])).toEqual([
    ["added", false],
    ["log", true],
    ["old", true],
  ]);
});
