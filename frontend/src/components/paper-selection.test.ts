// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { usePaperSelection } from "./paper-selection";

const PAPERS = ["a", "b", "c"];
let selected: string[] = [];
let root: Root;
const holder = document.createElement("div");

/** Three rows of 40 pixels, and empty space under them. */
function List() {
  const selection = usePaperSelection(PAPERS, "all", true);
  useLayoutEffect(() => {
    selected = [...selection.ids];
  });
  return createElement(
    "section",
    { id: "area", ...selection.areaProps },
    createElement(
      "table",
      { className: "paperTable" },
      createElement("tbody", null, PAPERS.map((id) => createElement("tr", { key: id, "data-paper-id": id }, createElement("td", { className: "selectCol" }), createElement("td", { className: "titleCell" })))),
    ),
  );
}
const at = (selector: string) => holder.querySelector(selector)!;
const point = (type: string, target: EventTarget, y: number) =>
  act(async () => void target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 200, clientY: y }), { pointerId: 1, isPrimary: true, pointerType: "mouse" })));

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  document.body.append(holder);
  root = createRoot(holder);
  await act(async () => root.render(createElement(List)));
  holder.querySelectorAll("tr").forEach((row, n) => (row.getBoundingClientRect = () => ({ top: n * 40, bottom: n * 40 + 40, left: 0, right: 800 }) as DOMRect));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("leaves a row that is dragged to the browser, and selects nothing on the way", async () => {
  const cell = at("[data-paper-id=a] .titleCell");
  await point("pointerdown", cell, 20);
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  await act(async () => void cell.dispatchEvent(press));
  // Were it prevented, the browser would start no drag.
  expect(press.defaultPrevented).toBe(false);
  await point("pointermove", window, 100);
  expect(selected).toEqual([]);
  await act(async () => void cell.dispatchEvent(new Event("dragstart", { bubbles: true })));
  await point("pointerup", window, 100);
  expect(selected).toEqual([]);
});

it("selects the row that is clicked", async () => {
  await point("pointerdown", at("[data-paper-id=b] .titleCell"), 60);
  await point("pointerup", window, 60);
  expect(selected).toEqual(["b"]);
});

it("selects with a box from under the list, and down the checkboxes", async () => {
  await point("pointerdown", at("#area"), 200);
  await point("pointermove", window, 60);
  await point("pointerup", window, 60);
  expect(selected).toEqual(["b", "c"]);
  await point("pointerdown", at("#area"), 200);
  await point("pointerup", window, 200);
  expect(selected).toEqual([]);
  await point("pointerdown", at("[data-paper-id=a] .selectCol"), 20);
  await point("pointermove", window, 60);
  await point("pointerup", window, 60);
  expect(selected).toEqual(["a", "b"]);
});
