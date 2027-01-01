// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { noteTags } from "@/lib/notebook-store";

import { NoteToolbar, NoteToolsProvider, type NoteTools } from "./note-tags";
import { SettingsDialog } from "./settings-dialog";

const nothing = () => undefined;
let changes: string[] = [];
let pins: Array<{ notebook_id: string; note_id: string }> = [];
let tags: string[] = [];
let page: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  changes = [];
  pins = [];
  tags = ["critiques"];
  noteTags.set(() => null);
  const books: Array<{ id: string; title: string; folder_id: string | null }> = [
    { id: "log", title: "Log", folder_id: "inner" },
    { id: "draft", title: "Draft", folder_id: "root" },
    { id: "far", title: "Elsewhere", folder_id: "other" },
  ];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname.replace(/^.*\/v1/, "");
    const method = init?.method ?? "GET";
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (method !== "GET") changes.push(`${method} ${path}`);
    const [, notebook_id, note_id] = /^\/notebooks\/(.+)\/pins\/(.+)$/.exec(path) ?? [];
    if (notebook_id) {
      pins = pins.filter((pin) => pin.notebook_id !== notebook_id || pin.note_id !== note_id);
      if (method === "PUT") pins.unshift({ notebook_id, note_id });
      return reply({ note_ids: pins.filter((pin) => pin.notebook_id === notebook_id).map((pin) => pin.note_id) });
    }
    if (path === "/notebook-pins") return reply(pins);
    if (path === "/note-tags") {
      if (method === "PUT") tags = (JSON.parse(String(init?.body)) as { tags: string[] }).tags;
      return reply({ tags });
    }
    if (path === "/folders")
      return reply([
        { id: "root", name: "Root", parent_id: null },
        { id: "inner", name: "Inner", parent_id: "root" },
        { id: "other", name: "Other", parent_id: null },
      ]);
    if (path === "/notebooks" && method === "POST") {
      const made = { id: "made", title: (JSON.parse(String(init?.body)) as { title: string }).title, folder_id: "root" };
      books.push(made);
      return reply(made);
    }
    if (path === "/notebooks") return reply(books);
    return reply([]);
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

const button = (words: string) => [...page.querySelectorAll("button")].find((each) => each.textContent?.trim() === words)!;
const offered = () => [...page.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
const press = (each: HTMLButtonElement) => act(async () => each.click());
const type = (words: string) =>
  act(async () => {
    const input = page.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, words);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const showNote = (notebookId: string | null) => {
  const tools: NoteTools = { notebookId, notebookTitle: "", folderId: "root", onTags: nothing, onError: nothing, onAdd: nothing, usesOf: () => [], onUse: nothing };
  return act(async () => root.render(createElement(NoteToolsProvider, { value: tools }, createElement(NoteToolbar, { id: "note", kind: "margin", tags: [] }))));
};

it("pins a note to the notebooks that are ticked, and to no other", async () => {
  await showNote("draft");
  await press(button("Pin"));
  // The one in use comes first, and those of another workspace are left out.
  expect(offered().map((each) => each.textContent)).toEqual(["Draft", "Log"]);
  expect(changes).toEqual([]);

  await press(offered()[1]);
  expect(changes).toEqual(["PUT /notebooks/log/pins/note"]);
  expect(offered().map((each) => each.getAttribute("aria-checked"))).toEqual(["false", "true"]);
  expect(button("Pinned").title).toBe("Pinned to Log");

  await press(offered()[0]);
  expect(button("Pinned").title).toBe("Pinned to Log, Draft");
  await press(offered()[1]);
  expect(changes.at(-1)).toBe("DELETE /notebooks/log/pins/note");
  expect(pins).toEqual([{ notebook_id: "draft", note_id: "note" }]);
});

it("pins a note to a new notebook", async () => {
  await showNote(null);
  await press(button("Pin"));
  await type("Gaps");
  await press(button("New notebook “Gaps”"));
  expect(changes).toEqual(["POST /notebooks", "PUT /notebooks/made/pins/note"]);
});

it("offers the tags that were set up before any note has them", async () => {
  await act(async () => root.render(createElement(SettingsDialog, { account: null, connections: [], onConnections: nothing, page: "tags", onPage: nothing, onClose: nothing })));
  await type("observations, #to  cite, Critiques");
  await press(button("Add"));
  expect(tags).toEqual(["critiques", "observations", "to cite"]);
  await press(button("Methods"));
  expect(tags).toEqual(["critiques", "observations", "to cite", "Methods"]);
  await press(page.querySelector<HTMLButtonElement>('[aria-label="Remove the tag to cite"]')!);
  expect(tags).toEqual(["critiques", "observations", "Methods"]);

  await showNote(null);
  await press(button("Add tag"));
  expect(offered().map((each) => each.textContent)).toEqual(["critiques", "observations", "Methods"]);
});
