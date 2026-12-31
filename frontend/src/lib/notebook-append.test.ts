import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { client } from "./api";
import { addToEnd, takeAdditions, withAtEnd } from "./notebook-append";
import type { Clip } from "./notebook-clips";

const figure = { type: "figure", paperId: "p1", page: 2 } as unknown as Clip;
const words = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const EMPTY = { type: "paragraph" };

beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: () => null } }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("puts what is added after the writing, in place of an empty last line", () => {
  const { content } = withAtEnd({ type: "doc", content: [words("One"), EMPTY] }, [figure, { type: "citation", paperId: "p1" }]);
  expect(content!.map(({ type }) => type)).toEqual(["paragraph", "figure", "paragraph", "paragraph"]);
  expect(content![2].content![0].type).toBe("citation");
  expect(content!.at(-1)).toEqual(EMPTY);
});

it("adds to a notebook that is not open, and takes it back", async () => {
  const before = { type: "doc", content: [words("One")] };
  vi.spyOn(client, "notebook").mockResolvedValue({ content: before, revision: 4 } as never);
  const save = vi.spyOn(client, "saveNotebook").mockResolvedValueOnce({ revision: 5 } as never).mockResolvedValueOnce({ revision: 6 } as never);
  const added = await addToEnd("n1", [figure], []);
  expect(save).toHaveBeenLastCalledWith("n1", withAtEnd(before, [figure]), 4);
  await added!.undo!();
  expect(save).toHaveBeenLastCalledWith("n1", before, 5);
});

it("leaves it to the editor when the notebook is on the page", async () => {
  const save = vi.spyOn(client, "saveNotebook");
  const add = vi.fn();
  const stop = takeAdditions("n1", add);
  expect(await addToEnd("n1", [figure], [])).toEqual({});
  expect(add.mock.calls).toEqual([[figure]]);
  expect(save).not.toHaveBeenCalled();
  stop();
});

it("does not write over what this browser has yet to save", async () => {
  vi.stubGlobal("window", { localStorage: { getItem: () => JSON.stringify({ content: { type: "doc" }, revision: 1 }) } });
  const read = vi.spyOn(client, "notebook");
  expect(await addToEnd("n1", [figure], [])).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
