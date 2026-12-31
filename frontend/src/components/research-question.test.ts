// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { folders } from "@/lib/notebook-store";

import { FolderTrail } from "./folder-trail";
import { ResearchQuestion } from "./research-question";

const folder = (id: string, name: string, parent_id: string | null, topic: string | null = null) => ({ id, name, parent_id, topic });
let kept = [folder("top", "Benchmarks", null, "Do models read verses well?"), folder("in", "Islam", "top")];
let asked = 0;
let page: HTMLElement;
let root: Root;
const show = (folderId: string | null) => act(async () => root.render(createElement(Fragment, null, createElement(FolderTrail, { folderId }), createElement(ResearchQuestion, { folderId, place: "reader" }))));
const trail = () => [...page.querySelectorAll(".pathBar a")].map((link) => link.textContent);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  asked = 0;
  folders.set(() => null);
  vi.stubGlobal("fetch", async () => {
    asked += 1;
    return new Response(JSON.stringify(kept), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

it("asks for the folders once for the trail and the question", async () => {
  await show("in");
  expect(trail()).toEqual(["Benchmarks", "Islam"]);
  expect(page.textContent).toContain("Do models read verses well?");
  expect(asked).toBe(1);
});

it("has the question from the first moment when the folders are known, so that the page below stays put", async () => {
  await act(async () => void (await folders.refresh()));
  act(() => root.render(createElement(ResearchQuestion, { folderId: "in", place: "reader" })));
  expect(page.textContent).toContain("Do models read verses well?");
});

it("closes only the question, so that its label stays to open it again", async () => {
  await show("in");
  const toggle = () => page.querySelector<HTMLButtonElement>(".researchQuestion .questionToggle")!;
  act(() => toggle().click());
  expect(page.textContent).not.toContain("Do models read verses well?");
  expect(toggle().textContent).toBe("Research question");
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  act(() => toggle().click());
  expect(page.textContent).toContain("Do models read verses well?");
});

it("takes no room in a folder where the question was turned off", async () => {
  kept = [...kept, folder("off", "Recipes", null, "")];
  await show("off");
  expect(trail()).toEqual(["Recipes"]);
  expect(page.querySelector(".researchQuestion")).toBeNull();
});

it("finds a folder that was made after the folders were read", async () => {
  await show("in");
  kept = [...kept, folder("new", "Methods", null, "Which methods hold up?")];
  await show("new");
  expect(trail()).toEqual(["Methods"]);
  expect(page.textContent).toContain("Which methods hold up?");
});
