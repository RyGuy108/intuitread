// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { MarginNote } from "@/lib/api";

import { MarginNotes, type MarginNotesProps } from "./margin-notes";

let root: Root;
let page: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

const show = (more: Partial<MarginNotesProps> = {}) =>
  act(async () =>
    root.render(
      createElement(MarginNotes, {
        paperId: "p",
        pageNumber: 1,
        height: 1000,
        cssHeight: "1000px",
        notes: [{ id: "a", page_number: 1, y: 0.2, text: "Mine", tags: [] } as unknown as MarginNote],
        teamNotes: [],
        current: true,
        starts: false,
        onStarted: () => undefined,
        onTeamNote: () => undefined,
        onCreate: async () => undefined,
        onUpdate: () => undefined,
        onDelete: () => undefined,
        ...more,
      }),
    ),
  );
const click = (target: Element, clientY: number) => act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, clientY })));
const draft = () => page.querySelector<HTMLElement>(".draft");

it("starts a note at the empty spot that is clicked, and moves it while it has no words", async () => {
  await show();
  expect(draft()).toBeNull();
  await click(page.querySelector(".marginColumn")!, 400);
  expect(draft()!.dataset.y).toBe("0.4");
  await click(page.querySelector(".marginColumn")!, 700);
  expect(draft()!.dataset.y).toBe("0.7");
  expect(page.querySelectorAll(".draft")).toHaveLength(1);
});

it("does not start one when a note is clicked", async () => {
  await show();
  await click(page.querySelector('[data-note="a"] p')!, 220);
  expect(draft()).toBeNull();
});

it("has a button for the keyboard, which Tab reaches on the page being read only", async () => {
  await show();
  expect(page.querySelector<HTMLButtonElement>(".marginStart")!.tabIndex).toBe(0);
  await show({ current: false });
  expect(page.querySelector<HTMLButtonElement>(".marginStart")!.tabIndex).toBe(-1);
});

it("leaves finding a source to the summary and the notebook", async () => {
  await show();
  await click(page.querySelector(".marginColumn")!, 400);
  expect(draft()!.querySelector("textarea")).not.toBeNull();
  expect(draft()!.textContent).not.toContain("Find a source");
});
