// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NotebookSummary } from "@/lib/api";

import { FolderNotebooks, notebooksIn } from "./folder-notebooks";

const notebook = (id: string, folder_id: string | null, title: string, excerpt = "") => ({ id, folder_id, title, excerpt, updated_at: "2026-12-30T10:00:00Z" }) as NotebookSummary;
/** As the server lists them: the one written in last first. */
const ALL = [
  notebook("n1", "inner", "Reading log"),
  notebook("n2", null, "Loose thoughts"),
  notebook("n3", "main", "Thesis outline", "The recall was measured"),
  notebook("n4", "other", "Protein log"),
];
const ids = (list: NotebookSummary[]) => list.map(({ id }) => id);

describe("the notebooks of a folder", () => {
  it("has those in the folders inside it too, after its own", () => {
    expect(ids(notebooksIn(ALL, ["main", "inner"], ""))).toEqual(["n3", "n1"]);
  });
  it("has all of them, or only those in no folder", () => {
    expect(ids(notebooksIn(ALL, null, ""))).toEqual(["n1", "n2", "n3", "n4"]);
    expect(ids(notebooksIn(ALL, [null], ""))).toEqual(["n2"]);
  });
  it("is narrowed down by the title and the writing", () => {
    expect(ids(notebooksIn(ALL, null, "LOG reading"))).toEqual(["n1"]);
    expect(ids(notebooksIn(ALL, ["main", "inner"], "recall"))).toEqual(["n3"]);
  });
});

describe("the section over the papers", () => {
  let root: Root;
  const page = document.createElement("div");
  const onNew = vi.fn();
  const show = (list: NotebookSummary[], searching = false) =>
    act(async () =>
      root.render(createElement(FolderNotebooks, { list, folderId: "main", folderName: (id) => (id === "inner" ? "Islam" : "Unfiled"), searching, onNew, onMove: () => undefined, onError: () => {} })),
    );
  const button = (name: string) => [...page.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
  const click = (element?: Element) => act(async () => void element!.dispatchEvent(new MouseEvent("click", { bubbles: true })));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("fetch", async () => new Response("[]", { status: 200 }));
    document.body.append(page);
    root = createRoot(page);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    onNew.mockClear();
  });

  it("names the folder of those that are in another one", async () => {
    await show([ALL[2], ALL[0]]);
    const tiles = [...page.querySelectorAll(".nbTile")].map((tile) => tile.textContent);
    expect(tiles[0]).not.toMatch(/Islam|Unfiled/);
    expect(tiles[1]).toContain("Islam");
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/notebooks/n3", "/notebooks/n1"]);
  });

  it("shows a row of them until all are asked for, and all that a search finds", async () => {
    const many = Array.from({ length: 6 }, (_, n) => notebook(`m${n}`, "main", `Notebook ${n}`));
    await show(many);
    expect(page.querySelectorAll(".nbTile")).toHaveLength(4);
    await click(button("Show all 6"));
    expect(page.querySelectorAll(".nbTile")).toHaveLength(6);
    await click(button("Show fewer"));
    await show(many, true);
    expect(page.querySelectorAll(".nbTile")).toHaveLength(6);
  });

  it("starts a notebook only when asked to", async () => {
    await show([]);
    expect(page.textContent).toContain("Write here with your highlights");
    expect(onNew).not.toHaveBeenCalled();
    await click(button("New notebook"));
    expect(onNew).toHaveBeenCalledTimes(1);
  });
});
