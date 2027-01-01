// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Folder, Paper, ReaderNote } from "@/lib/api";
import { NOTHING_WRITTEN } from "@/lib/notebook-notes";
import { folders, libraryPapers } from "@/lib/notebook-store";

import { NotesPanel, type NotesTab } from "./notebook-notes";

const folder = (id: string, name: string, parent_id: string | null) => ({ id, name, parent_id, topic: null, created_at: "" }) as Folder;
const FOLDERS = [folder("thesis", "Thesis", null), folder("sources", "Sources", "thesis"), folder("islam", "Islam", "sources"), folder("methods", "Methods", "thesis"), folder("proteins", "Proteins", null)];
/** One paper with one note in each folder, and one that is in none. */
const PLACES = ["thesis", "sources", "islam", "methods", "proteins", null];
const PAPERS = PLACES.map((folder_id) => ({ id: `on ${folder_id}`, title: `On ${folder_id}`, authors: [], year: 2020, folder_id }) as unknown as Paper);
const NOTES = PLACES.map((place) => ({ id: `note ${place}`, kind: "margin", paper_id: `on ${place}`, page_number: 1, quote: "", text: `About ${place}`, color: null, tags: [], created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" }) as ReaderNote);
const from = (...places: Array<string | null>) => NOTES.filter((note) => places.some((place) => note.id === `note ${place}`));

let root: Root;
let page: HTMLElement;
let asked: string[];
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  asked = [];
  // Answers as the server does for a notebook in Sources, or in no folder.
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url, "http://localhost").pathname.replace("/api/v1", "") + new URL(url, "http://localhost").search;
    asked.push(path);
    const answer = path.startsWith("/folders")
      ? FOLDERS
      : path.startsWith("/papers")
        ? PAPERS
        : path.startsWith("/notebooks/loose/")
          ? from(null)
          : path.endsWith("?own_folder=true")
            ? from("sources")
            : path.startsWith("/notebooks/")
              ? from("thesis", "sources", "islam", "methods")
              : [];
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

async function show(notebookId: string, folderId: string | null, { tab = "all" as NotesTab, pinned = [] as string[], onMove = () => undefined as void } = {}) {
  const nothing = () => undefined;
  const pins = { ids: pinned, has: (id: string) => pinned.includes(id), toggle: async () => undefined };
  const props = { notebookId, folderId, onMove, used: new Set<string>(), pins, tab, onTab: nothing, writing: NOTHING_WRITTEN, asked: null, onAsked: nothing, claim: null,
      onOutline: () => undefined,
      onInsert: nothing, onOpen: nothing, onError: nothing };
  await act(async () => root.render(createElement(NotesPanel, props)));
  await act(async () => void (await Promise.all([folders.refresh(), libraryPapers.refresh()])));
}
const texts = (selector: string) => [...page.querySelectorAll(selector)].map((each) => each.textContent!.trim());
const select = () => page.querySelector<HTMLSelectElement>(".nbScope select")!;

it("lists the notes of the whole research folder by folder, the notebook's own folder first", async () => {
  await show("one", "sources");
  expect([...select().options].map((each) => each.text)).toEqual(["All of Thesis", "Only Sources"]);
  expect(texts(".nbFolderHead")).toEqual(["Sources1", "Thesis1", "Methods1", "Sources ›Islam1"]);
  expect(page.textContent).not.toContain("About proteins");
});

it("can be narrowed to the notebook's own folder, and stays so", async () => {
  await show("two", "sources");
  await act(async () => {
    select().value = "own";
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(asked).toContain("/notebooks/two/notes?own_folder=true");
  expect(texts(".nbCount span")).toEqual(["1 note"]);
  expect(texts(".nbFolderHead")).toEqual([]);
  await act(async () => root.unmount());
  root = createRoot(page);
  await show("two", "sources");
  expect(select().value).toBe("own");
});

it("counts only the pinned notes it lists, and says that there are others", async () => {
  await show("three", "sources", { tab: "pinned", pinned: ["note islam", "note proteins"] });
  expect(texts(".nbTabs .foldCount")).toEqual(["1"]);
  expect(texts(".nbEmpty")).toEqual(["1 more pinned note is on papers that are not in Thesis."]);
});

it("offers a folder to a notebook that is in none", async () => {
  const onMove = vi.fn();
  await show("loose", null, { onMove });
  expect(texts(".nbCount span")).toEqual(["1 note"]);
  expect(page.querySelector(".nbScope")!.textContent).toContain("Papers in no folder");
  await act(async () => page.querySelector<HTMLButtonElement>(".nbScope button")!.click());
  expect(onMove).toHaveBeenCalledOnce();
});

it("lists only the notes with a tag when the tag is pressed, with a chip that takes it off", async () => {
  const tagged = NOTES.find(({ id }) => id === "note islam")!;
  tagged.tags = ["critique"];
  await show("tagged", "sources");
  await act(async () => page.querySelector<HTMLButtonElement>(".noteTag .tagName")!.click());
  expect(texts(".nbCount span")).toEqual(["1 of 4 notes"]);
  expect(texts(".nbChip > span")).toEqual(["critique"]);
  await act(async () => page.querySelector<HTMLButtonElement>(".nbChip button")!.click());
  expect(texts(".nbCount span")).toEqual(["4 notes"]);
  tagged.tags = [];
});
