// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useRoom } from "./use-room";

afterEach(() => vi.unstubAllGlobals());

it("goes by the width of the element, not of the window, and follows it", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let resized = () => {};
  const stopped = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect = stopped;
    },
  );
  let width = 700;
  const seen: string[] = [];
  function Paper() {
    const { measure, className, narrow } = useRoom(() => 1600);
    seen.push(`${className} ${narrow}`.trim());
    return createElement("div", {
      ref: (element: HTMLElement | null) => {
        if (element) Object.defineProperty(element, "offsetWidth", { configurable: true, get: () => width });
        return measure(element);
      },
    });
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Paper)));
  expect(seen[0]).toBe("false"); // the guess
  expect(seen.at(-1)).toBe("upTo1500 upTo1180 upTo960 upTo900 upTo760 upTo720 true");
  const resizeTo = (next: number) =>
    act(async () => {
      width = next;
      resized();
    });
  await resizeTo(961);
  expect(seen.at(-1)).toBe("upTo1500 upTo1180 false");
  await resizeTo(960);
  expect(seen.at(-1)).toBe("upTo1500 upTo1180 upTo960 true");
  // Hidden, it has no width, and keeps its layout for when it is back.
  await resizeTo(0);
  expect(seen.at(-1)).toBe("upTo1500 upTo1180 upTo960 true");
  await act(async () => root.unmount());
  expect(stopped).toHaveBeenCalled();
});
