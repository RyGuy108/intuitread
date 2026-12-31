// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Folder, NotebookSummary } from "@/lib/api";
import { folders, notebooks } from "@/lib/notebook-store";
import { paperTab } from "@/lib/notebook-tabs";

import { NotebookChoice } from "./notebook-choice";
import { OpenList } from "./open-list";

const folder = (id: string, name: string, parent_id: string | null = null) => ({ id, name, parent_id, topic: null, created_at: "" }) as Folder;
const FOLDERS = [folder("thesis", "Thesis"), folder("islam", "Islam", "thesis"), folder("proteins", "Proteins")];
const ENTRIES = [
  { id: "n1", title: "Log", by: "", folderId: "proteins" },
  { id: paperTab("p1"), title: "Verses", by: "Ann Smith, 2020", folderId: "islam" },
  { id: "n2", title: "Outline", by: "", folderId: "thesis" },
  { id: "n3", title: "Log", by: "", folderId: "islam" },
];

let root: Root;
let page: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

const lines = () => [...page.querySelectorAll("[role=listbox] > li")].map((each) => each.textContent!.trim());
const chosen = () => page.querySelector("[aria-selected=true]")?.textContent;
const box = () => page.querySelector("input")!;
const press = (key: string, more: KeyboardEventInit = {}) => act(async () => void box().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
async function show(more: Partial<React.ComponentProps<typeof OpenList>> = {}) {
  const props = { entries: ENTRIES, folders: FOLDERS, folderId: "islam", loading: false, label: "All", placeholder: "", onOpen: vi.fn(), onNew: vi.fn(), ...more };
  await act(async () => root.render(createElement(OpenList, props)));
  return props;
}

it("goes folder by folder from the one in use, and to the others on request", async () => {
  await show();
  expect(lines()).toEqual(["Islam", "VersesAnn Smith, 2020", "Log", "Thesis", "Outline", "All folders1 more", "New notebookin Islam"]);
  for (let n = 0; n < 3; n++) await press("ArrowDown");
  expect(chosen()).toContain("All folders");
  await press("Enter");
  expect(lines()).toEqual(["Islam", "VersesAnn Smith, 2020", "Log", "Thesis", "Outline", "Proteins", "Log", "New notebookin Islam"]);
  expect(chosen()).toBe("Log");
});

it("waits until it knows which folder things are in, and offers nothing until then", async () => {
  const { onNew } = await show({ folders: [], loading: true });
  expect(lines()).toEqual(["Loading…"]);
  await type("log");
  await press("Enter");
  expect(onNew).not.toHaveBeenCalled();
});

it("finds everything by typing, and says which folder each is in", async () => {
  const { onOpen } = await show();
  await type("log");
  expect(lines()).toEqual(["LogIslam", "In other folders", "LogProteins", "New notebook “log”in Islam"]);
  await press("ArrowDown");
  await press("Enter", { ctrlKey: true });
  expect(onOpen).toHaveBeenCalledWith("n1", true);
});

it("starts with what was open before, when that is of the same research", async () => {
  await show({ before: "n2" });
  expect(lines().slice(0, 4)).toEqual(["Open before this", "OutlineThesis", "Islam", "VersesAnn Smith, 2020"]);
  await show({ before: "n1" });
  expect(lines()[0]).toBe("Islam");
});

it("asks which notebook to write in, and makes one only when that is chosen", async () => {
  const made: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init?.method === "POST") made.push(JSON.parse(String(init.body)));
    const answer = init?.method === "POST" ? { id: "made", title: "", folder_id: "islam" } : path.endsWith("/folders") ? FOLDERS : ENTRIES.filter(({ id }) => id.startsWith("n")).map(({ id, title, folderId }) => ({ id, title, folder_id: folderId }) as NotebookSummary);
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const onChoose = vi.fn();
  await act(async () => root.render(createElement(NotebookChoice, { folderId: "islam", onChoose, onError: vi.fn() })));
  await act(async () => void (await Promise.all([folders.refresh(), notebooks.refresh()])));
  expect(page.textContent).toContain("Kept in Islam, with this paper.");
  expect(lines()).toEqual(["Islam", "Log", "Thesis", "Outline", "All folders1 more"]);
  expect(made).toEqual([]);
  await act(async () => page.querySelectorAll<HTMLElement>("[role=option]")[1].click());
  expect(onChoose).toHaveBeenLastCalledWith("n2");
  expect(made).toEqual([]);
  await act(async () => page.querySelector<HTMLButtonElement>(".button.primary")!.click());
  expect(made).toMatchObject([{ folder_id: "islam" }]);
  expect(onChoose).toHaveBeenLastCalledWith("made");
});
