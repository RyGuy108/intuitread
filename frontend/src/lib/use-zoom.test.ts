// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useZoom } from "./use-zoom";

const LETTER = 612;
let room = 1000;
let resized = () => {};
let zoom: ReturnType<typeof useZoom>;
let root: Root;

const measured = (element: HTMLElement | null, name: string, get: () => number) => element && Object.defineProperty(element, name, { configurable: true, get });
const pages: { current: HTMLElement | null } = { current: null };
const setPages = (element: HTMLElement | null) => {
  pages.current = element;
  measured(element, "clientWidth", () => room);
  if (element) element.scrollBy = () => {};
};
const setPage = (element: HTMLElement | null) => void measured(element, "offsetWidth", () => LETTER * Number(element?.closest<HTMLElement>(".pages")?.style.getPropertyValue("--zoom") || 1));

/** One Letter page in a view that is `room` wide. */
function Paper({ snug }: { snug: boolean }) {
  const now = useZoom(pages, { ready: true, chosen: () => 1.2, starting: () => 1.2, inUse: true, snug });
  useLayoutEffect(() => {
    zoom = now;
  });
  return createElement("div", { className: "pages", ref: setPages }, createElement("div", { className: "pageRow" }, createElement("div", { className: "pdfPage", ref: setPage })));
}
const show = (snug: boolean) => act(async () => root.render(createElement(Paper, { snug })));
const give = (width: number) =>
  act(async () => {
    room = width;
    resized();
    vi.advanceTimersByTime(500);
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps a whole page in view while there is little room, and then gives it back its size", async () => {
  await show(false);
  await give(1000);
  await show(true);
  await give(612);
  expect(zoom.scale).toBe(1);
  // What is remembered for the next time is the size that was chosen.
  expect(zoom.choice()).toBe(1.2);
  await give(306);
  expect(zoom.scale).toBe(0.5);
  await give(612);
  expect(zoom.scale).toBe(1);
  // Never larger than it was chosen to be.
  await give(2000);
  expect(zoom.scale).toBe(1.2);
  await give(612);
  await show(false);
  expect(zoom.scale).toBe(1.2);
});

it("leaves a page that was made larger by hand as it is", async () => {
  await show(true);
  await give(612);
  await act(async () => zoom.step(1));
  expect([zoom.scale, zoom.choice()]).toEqual([1.2, 1.2]);
  await act(async () => zoom.step(1));
  expect(zoom.scale).toBe(1.4);
  await give(500);
  expect(zoom.scale).toBe(1.4);
  await show(false);
  expect(zoom.scale).toBe(1.4);
});
