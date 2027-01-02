// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Folder, MediaFile, Paper } from "@/lib/api";
import type { PaperObject } from "@/lib/objects";

const object = (kind: PaperObject["kind"], label: string, caption: string) => ({ kind, label, caption, page: 3 }) as PaperObject;
const looked: string[] = [];
vi.mock("@/lib/notebook-figures", () => ({
  paperObjects: async (id: string) => {
    looked.push(id);
    return id === "noise" ? [object("figure", "Figure 1", "Figure 1: Noise schedule"), object("equation", "Equation 1", "")] : [object("table", "Table 2", "Table 2: Accuracy of each run")];
  },
  cutFigure: async () => null,
  docOf: async () => null,
  drawFigure: async () => null,
}));

import { FiguresPanel } from "./notebook-figures";

const FOLDERS = ["thesis", "other"].map((id) => ({ id, name: id, parent_id: null, topic: null, created_at: "" }) as Folder);
const PAPERS = [["noise", "thesis"], ["runs", "thesis"], ["elsewhere", "other"]].map(([id, folder_id]) => ({ id, title: `On ${id}`, authors: [], year: 2020, folder_id }) as unknown as Paper);
const own = (id: string, folder_id: string | null) => ({ id, kind: "picture", caption: `Mine in ${id}`, folder_id, created_at: "2027-01-01T00:00:00Z" }) as MediaFile;
const OWN = [own("here", "thesis"), own("there", "other"), own("nowhere", null)];

let root: Root;
let page: HTMLElement;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  looked.length = 0;
  // Nothing is in view.
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url, "http://localhost").pathname;
    const answer = path.endsWith("/folders") ? FOLDERS : path.endsWith("/papers") ? PAPERS : path.endsWith("/media") ? OWN : [];
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
  const nothing = () => undefined;
  await act(async () => root.render(createElement(FiguresPanel, { folderId: "thesis", cited: new Set(["paper:runs"]), onInsert: nothing, onOpen: nothing, onError: nothing })));
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

it("shows what is in the workspace, the cited papers first, and opens no PDF before it is in view", () => {
  expect([...page.querySelectorAll(".nbPaperFigures")].map((each) => each.getAttribute("aria-label"))).toEqual(["On runs", "On noise"]);
  expect(page.textContent).toContain("Mine in here");
  expect(page.textContent).toContain("Mine in nowhere");
  expect(page.textContent).not.toContain("Mine in there");
  expect(looked).toEqual([]);
});

it("searches the captions of every paper in the workspace", async () => {
  const search = page.querySelector<HTMLInputElement>("input[type=search]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "noise");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  expect(looked).toEqual(["runs", "noise"]);
  // Equations are in References.
  expect([...page.querySelectorAll(".nbFigureCard > p")].map((each) => each.textContent)).toEqual(["Figure 1 Noise schedule"]);
});
