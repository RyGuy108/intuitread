import { describe, expect, it } from "vitest";

import type { NotebookSummary } from "./api";
import { notebookFor, withUsed, type Used } from "./notebook-beside";

const notebook = (id: string, folder_id: string | null) => ({ id, folder_id, title: id }) as NotebookSummary;
const ALL = [notebook("chapter", "thesis"), notebook("log", "islam"), notebook("proteins", "proteins")];
const NONE: Used = { papers: new Map(), folders: new Map() };
const id = (used: Used, paper: string, folder: string | null | undefined) => notebookFor(ALL, used, paper, folder)?.id ?? null;

describe("the notebook that opens beside a paper", () => {
  it("is left to the reader when none was used there, whatever there is", () => {
    expect(id(NONE, "p1", "islam")).toBeNull();
    expect(id(withUsed(NONE, "proteins", { paperId: "other", folderId: "proteins" }), "p1", "islam")).toBeNull();
    expect(id(withUsed(NONE, "proteins", { paperId: "other", folderId: null }), "p1", "islam")).toBeNull();
  });

  it("is the last one used with it, or else with its folder", () => {
    let used = withUsed(NONE, "log", { paperId: "p1", folderId: "islam" });
    used = withUsed(used, "chapter", { paperId: "p2", folderId: "islam" });
    expect([id(used, "p1", "islam"), id(used, "p2", "islam"), id(used, "p3", "islam")]).toEqual(["log", "chapter", "chapter"]);
    // The paper is moved: it keeps its notebook.
    expect(id(used, "p1", "proteins")).toBe("log");
  });

  it("is one used with papers in no folder, for another of those", () => {
    const used = withUsed(NONE, "log", { paperId: "p1", folderId: null });
    expect(id(used, "p2", null)).toBe("log");
    // Not known yet which folder it is in.
    expect(id(used, "p2", undefined)).toBeNull();
  });

  it("is not one that was deleted", () => {
    const used = withUsed(withUsed(NONE, "chapter", { folderId: "islam" }), "gone", { paperId: "p1" });
    expect(id(used, "p1", "islam")).toBe("chapter");
    expect(id(withUsed(used, "gone", { folderId: "islam" }), "p1", "islam")).toBeNull();
  });

  it("stays the same object when nothing changes, and forgets what is oldest", () => {
    const used = withUsed(NONE, "log", { paperId: "p1", folderId: "islam" });
    expect(withUsed(used, "log", { paperId: "p1", folderId: "islam" })).toBe(used);
    let many = NONE;
    for (let n = 0; n < 600; n++) many = withUsed(many, "log", { paperId: `p${n}` });
    expect(many.papers.size).toBe(500);
    expect([many.papers.has("p0"), many.papers.has("p599")]).toEqual([false, true]);
  });
});
