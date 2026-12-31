// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { folders, libraryPapers, notebooks } from "@/lib/notebook-store";
import { paperTab } from "@/lib/notebook-tabs";

import { OpenTabsRow, type Switching } from "./open-tabs";

const FOLDERS = ["Islam", "Methods"].map((name) => ({ id: name, name, parent_id: null, topic: null }));
const NOTEBOOKS = [
  { id: "n1", title: "Log", folder_id: "Islam" },
  { id: "n2", title: "Log", folder_id: "Methods" },
];
const PAPERS = [{ id: "p1", title: "Verses", authors: [], year: null, folder_id: "Islam" }];

let root: Root;
let page: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url, "http://localhost").pathname;
    return new Response(JSON.stringify(path.endsWith("/folders") ? FOLDERS : path.endsWith("/notebooks") ? NOTEBOOKS : PAPERS), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

async function show(switching: Switching, shown = ["n1"]) {
  const onSwitching = vi.fn();
  const nothing = () => undefined;
  const open = { tabs: ["n1", "n2", paperTab("p1")], recent: [paperTab("p1"), "n2", "n1"], pairs: [] };
  await act(async () =>
    root.render(createElement(OpenTabsRow, { open, shown, active: "n1", folderId: "Islam", named: null, onOpen: nothing, onNew: nothing, onClose: nothing, onMove: nothing, onArrange: nothing, dragged: null, onDrag: nothing, switching, onSwitching })),
  );
  await act(async () => void (await Promise.all([folders.refresh(), notebooks.refresh(), libraryPapers.refresh()])));
  return onSwitching;
}

it("names the folder of tabs that have the same name, and of no others", async () => {
  await show(null);
  expect([...page.querySelectorAll(".openTab")].map((tab) => [...tab.querySelectorAll("button:first-child > span")].map((each) => each.textContent))).toEqual([["Log", "Islam"], ["Log", "Methods"], ["Verses"]]);
});

it("opens the list with the keyboard, outside of the row, which small screens hide", async () => {
  const onSwitching = await show(null);
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, cancelable: true })));
  expect(onSwitching).toHaveBeenCalledWith("here");
  await show("here");
  const dialog = page.querySelector("[role=dialog]")!;
  expect(dialog.closest(".tabRow")).toBeNull();
  expect(document.activeElement).toBe(dialog.querySelector("input"));
});

it("goes back to what was open before, and not to what is in view", async () => {
  const first = () => page.querySelector("[role=option]")?.textContent;
  await show("here", ["n1", "n2"]);
  expect(first()).toBe("VersesIslam");
});
