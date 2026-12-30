import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { askEarly, earlyScript, forgetEarly, takeEarly } from "./early";

const API = "http://api.test/api/v1";
const asked = vi.fn((url: string) => Promise.resolve(new Response(url, { status: url.endsWith("/chat") ? 500 : 200 })));

beforeEach(() => {
  asked.mockClear();
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", asked);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const paths = () => asked.mock.calls.map(([url]) => url.slice(API.length));

/** What the script in <head> asks for on that page. The PDF is left out: no `import` here. */
function start(pathname: string) {
  const started: string[] = [];
  const script = earlyScript(API).replaceAll("import(", "load(");
  const load = () => new Promise(() => undefined);
  new Function("window", "location", "Worker", "load", script)(
    window,
    { pathname },
    function Worker(this: { file: string }, file: string) {
      started.push(file);
    },
    load,
  );
  return started;
}

test("the library's page asks for what the library shows", () => {
  start("/");
  expect(paths()).toEqual(["/account", "/folders", "/papers", "/reading-maps", "/web-links"]);
});

test("a paper's page asks for the paper and starts its PDF", () => {
  expect(start("/papers/ab-12")).toEqual(["/pdf.worker.min.mjs"]);
  expect(paths()).toEqual(["/account", ...["", "/highlights", "/margin-notes", "/backlinks", "/chat"].map((x) => `/papers/ab-12${x}`)]);
  expect(window.__pdf?.paperId).toBe("ab-12");
});

test("other pages ask for nothing", () => {
  expect(start("/teams")).toEqual([]);
  expect(paths()).toEqual([]);
});

test("an early answer is used once", async () => {
  askEarly(API, "p");
  askEarly(API, "p");
  expect(asked).toHaveBeenCalledTimes(5);
  expect(await (await takeEarly("/papers/p"))?.text()).toBe(`${API}/papers/p`);
  expect(await takeEarly("/papers/p")).toBeNull();
});

test("one that failed, is old or came before a change is not used", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  askEarly(API, "p");
  expect(await takeEarly("/papers/p/chat")).toBeNull();
  vi.advanceTimersByTime(10_001);
  expect(await takeEarly("/papers/p")).toBeNull();
  askEarly(API, "p");
  forgetEarly();
  expect(await takeEarly("/papers/p")).toBeNull();
});
