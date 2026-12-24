import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { keepWhileReading } from "./keep-while-reading";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", { visibilityState: "visible" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("pings each minute while someone reads, and not for a tab that is hidden or left alone", () => {
  const ping = vi.fn();
  const stop = keepWhileReading(ping);
  vi.advanceTimersByTime(5 * 60_000);
  expect(ping).toHaveBeenCalledTimes(5);
  vi.advanceTimersByTime(60 * 60_000);
  expect(ping).toHaveBeenCalledTimes(9); // nobody there from the tenth minute on
  window.dispatchEvent(new Event("wheel"));
  vi.advanceTimersByTime(60_000);
  expect(ping).toHaveBeenCalledTimes(10);
  vi.stubGlobal("document", { visibilityState: "hidden" });
  vi.advanceTimersByTime(3 * 60_000);
  expect(ping).toHaveBeenCalledTimes(10);
  stop();
  vi.stubGlobal("document", { visibilityState: "visible" });
  window.dispatchEvent(new Event("wheel"));
  vi.advanceTimersByTime(3 * 60_000);
  expect(ping).toHaveBeenCalledTimes(10);
});
