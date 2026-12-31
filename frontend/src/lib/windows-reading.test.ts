// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Every window has this module to itself, and they hear each other over the channel.
class Channel {
  static all = new Set<Channel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor() {
    Channel.all.add(this);
  }
  postMessage(data: unknown) {
    for (const other of Channel.all) if (other !== this) other.onmessage?.({ data });
  }
}
const newWindow = async () => {
  vi.resetModules();
  return import("./windows");
};
const place = { page: 3, quote: "A claim." };

beforeEach(() => vi.stubGlobal("BroadcastChannel", Channel));
afterEach(() => {
  Channel.all.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("leads a link to either of two papers that another window shows side by side", async () => {
  const app = await newWindow();
  const [onFirst, onSecond] = [vi.fn(), vi.fn()];
  const stopFirst = app.beReading("p1", onFirst);
  app.beReading("p2", onSecond);
  const apart = await newWindow();
  apart.watchWindows();
  window.history.replaceState(null, "", "/notebooks/n1?window=1");
  expect(apart.showPaper("p2", place)).toBe("shown");
  expect(onSecond).toHaveBeenCalledWith(place);
  expect(onFirst).not.toHaveBeenCalled();
  expect(apart.showPaper("p1", place)).toBe("shown");
  expect(onFirst).toHaveBeenCalledWith(place);
  // One of them is closed: the other is still found, and the closed one opens in a window of its own.
  stopFirst();
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  apart.showPaper("p1", place);
  expect(onFirst).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenCalled();
  expect(apart.showPaper("p2", place)).toBe("shown");
  expect(onSecond).toHaveBeenCalledTimes(2);
});
