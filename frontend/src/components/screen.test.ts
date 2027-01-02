// @vitest-environment jsdom
import { act, createElement, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { folders, libraryPapers, notebooks } from "@/lib/notebook-store";
import { keepTabs, openTabs, paperTab } from "@/lib/notebook-tabs";
import { hasWindow, watchWindows } from "@/lib/windows";

import type { EditorProps } from "./notebook-editor";
import type { ReaderProps } from "./reader";
import { Screen } from "./screen";

// The router, as far as the screen needs it: the address, and the browser's own way back.
const router = vi.hoisted(() => ({ push: vi.fn(), listeners: new Set<() => void>() }));
vi.mock("next/navigation", () => {
  const useAddress = () =>
    useSyncExternalStore(
      (listener) => (router.listeners.add(listener), () => void router.listeners.delete(listener)),
      () => window.location.pathname + window.location.search,
    );
  return {
    useRouter: () => router,
    usePathname: () => useAddress().split("?")[0],
    useSearchParams: () => new URLSearchParams(useAddress().split("?")[1] ?? ""),
  };
});

// Stand-ins that keep what they were given, and how often each was put on the page.
const seen = vi.hoisted(() => ({ paper: null as unknown, papers: new Map<string, unknown>(), notebooks: new Map<string, unknown>(), mounted: [] as string[] }));
vi.mock("./reader", () => ({
  Reader: (props: ReaderProps) => {
    const { paperId } = props;
    useEffect(() => {
      seen.paper = props;
      seen.papers.set(paperId, props);
    });
    useEffect(() => void seen.mounted.push(paperId), [paperId]);
    return createElement("div", { "data-paper": paperId }, props.lead, createElement("a", { href: "/papers/p2?page=4&quote=Two" }, "cited"), createElement("a", { href: "/notebooks/n2" }, "noted"), props.end);
  },
}));
vi.mock("./notebook-editor", () => ({
  NotebookEditor: (props: EditorProps) => {
    const [typed, setTyped] = useState("");
    const { id } = props;
    useEffect(() => {
      seen.notebooks.set(id, props);
    });
    useEffect(() => void seen.mounted.push(id), [id]);
    return createElement("div", { "data-notebook": id }, createElement("button", { onClick: () => setTyped(`${typed}x`) }, typed || "write"), createElement("a", { href: "/papers/p1?page=3&quote=One" }, "cite"), props.end);
  },
}));

const paperAt = (id: string, folder_id: string) => ({ id, title: `Paper ${id}`, authors: [], year: null, folder_id });
const PAPERS = [paperAt("p1", "f"), paperAt("p2", "f"), paperAt("q1", "g"), paperAt("q2", "inside g")];
const FOLDERS = [["f", null], ["g", null], ["inside g", "g"]].map(([id, parent_id]) => ({ id, name: `Folder ${id}`, parent_id, topic: null }));
const NOTEBOOKS = ["n1", "n2", "n3"].map((id) => ({ id, title: `Notebook ${id}`, folder_id: "f" }));
const paper = () => seen.paper as ReaderProps;
const paperOf = (id: string) => seen.papers.get(id) as ReaderProps;
const notebook = (id: string) => seen.notebooks.get(id) as EditorProps;

let root: Root;
let page: HTMLElement;
const { pushState, replaceState } = window.history;
const at = () => window.location.pathname + window.location.search;
const tell = () => router.listeners.forEach((listener) => listener());
/** What is on the left and on the right, and which of them is in use. */
const sides = () =>
  [...page.querySelectorAll<HTMLElement>(".side:not([hidden])")]
    .sort((a, b) => Number(b.classList.contains("left")) - Number(a.classList.contains("left")))
    .map((side) => {
      const id = side.querySelector<HTMLElement>("[data-paper]")?.dataset.paper ?? side.querySelector<HTMLElement>("[data-notebook]")?.dataset.notebook ?? "choose";
      return side.classList.contains("inUse") ? `${id}*` : id;
    });
const side = (id: string) => page.querySelector<HTMLElement>(`[data-paper=${id}], [data-notebook=${id}]`)!;
const click = (element: Element | null | undefined) =>
  act(async () => {
    element!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
const tab = (title: string) => [...page.querySelectorAll<HTMLElement>(".openTab > button:first-child")].find((each) => each.textContent === title);
const inSide = (id: string, text: string) => [...side(id).querySelectorAll("a, button")].find((each) => each.textContent === text);

async function visit(address: string, tabs: string[] = []) {
  replaceState.call(window.history, null, "", address);
  keepTabs({ tabs, recent: tabs, pairs: [] });
  await act(async () => root.render(createElement(Screen)));
  await act(async () => void (await Promise.all([folders.refresh(), notebooks.refresh(), libraryPapers.refresh()])));
  await vi.waitFor(() => expect(page.querySelector("[data-paper], [data-notebook]")).not.toBeNull());
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  window.innerWidth = 1440;
  for (const [name, original] of [["pushState", pushState], ["replaceState", replaceState]] as const)
    window.history[name] = (...given: Parameters<History["pushState"]>) => {
      original.apply(window.history, given);
      tell();
    };
  window.addEventListener("popstate", tell);
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url, "http://localhost").pathname;
    return new Response(JSON.stringify(path.endsWith("/folders") ? FOLDERS : path.endsWith("/notebooks") ? NOTEBOOKS : PAPERS), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  seen.mounted = [];
  seen.notebooks.clear();
  seen.papers.clear();
  router.push.mockClear();
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  window.removeEventListener("popstate", tell);
  Object.assign(window.history, { pushState, replaceState });
  vi.unstubAllGlobals();
});

it("keeps the notebook, with what can be undone in it, while papers are switched beside it", async () => {
  await visit("/papers/p1?notebook=n1", [paperTab("p1"), paperTab("p2"), "n1"]);
  await click(inSide("n1", "write"));
  expect(sides()).toEqual(["p1", "n1*"]);
  // The paper is used last, so its side is the one that changes.
  await click(side("p1"));
  await click(tab("Paper p2"));
  expect(sides()).toEqual(["p2*", "n1"]);
  expect(at()).toBe("/papers/p2?notebook=n1");
  expect(side("n1").textContent).toContain("x");
  expect(seen.mounted.filter((id) => id === "n1")).toHaveLength(1);
  // Now the notebook is used last. It makes room, and is as it was when it comes back.
  await click(side("n1"));
  await click(tab("Paper p1"));
  expect(sides()).toEqual(["p2", "p1*"]);
  await click(tab("Notebook n1"));
  expect(sides()).toEqual(["p2", "n1*"]);
  expect(side("n1").textContent).toContain("x");
  expect(seen.mounted.filter((id) => id === "n1")).toHaveLength(1);
});

it("shows two papers, each at its own place, with the keys for the one in use", async () => {
  await visit("/papers/p1?paper=p2&page=5&quote=Five", [paperTab("p1"), paperTab("p2"), "n1"]);
  expect(sides()).toEqual(["p1*", "p2"]);
  expect([paperOf("p1").arrival, paperOf("p2").arrival]).toMatchObject([{ page: 5, quote: "Five" }, { page: null, quote: null }]);
  expect([paperOf("p1").inUse, paperOf("p2").inUse]).toEqual([true, false]);
  await click(side("p2"));
  expect([paperOf("p1").inUse, paperOf("p2").inUse]).toEqual([false, true]);
  // A link in one to a place in the other shows it there, and the first stays where it is.
  const before = paperOf("p1").arrival;
  await click(inSide("p1", "cited"));
  expect(sides()).toEqual(["p1", "p2*"]);
  expect(paperOf("p2").arrival).toMatchObject({ page: 4, quote: "Two" });
  expect(paperOf("p1").arrival).toBe(before);
  // That place is not the first paper's, so the address doesn't say that it is.
  expect(at()).toBe("/papers/p1?paper=p2");
  expect(seen.mounted).toEqual(["p1", "p2"]);
});

it("puts a notebook in the place of the other paper, and keeps the keys for the paper beside it", async () => {
  await visit("/papers/p1?paper=p2", [paperTab("p1"), paperTab("p2"), "n1"]);
  await act(async () => paperOf("p1").onNotebook("n1", false));
  expect([sides(), at()]).toEqual([["p1", "n1*"], "/papers/p1?notebook=n1"]);
  expect(paperOf("p1").inUse).toBe(true);
  expect(openTabs().tabs).toContain(paperTab("p2"));
});

it("changes the side that was used last, and goes back with the browser", async () => {
  await visit("/notebooks/n1?beside=n2", ["n1", "n2", "n3"]);
  await click(side("n1"));
  await click(tab("Notebook n3"));
  expect(sides()).toEqual(["n3*", "n2"]);
  expect(at()).toBe("/notebooks/n3?beside=n2");
  await act(async () => {
    const back = new Promise((done) => window.addEventListener("popstate", done, { once: true }));
    window.history.back();
    await back;
  });
  expect(sides().map((id) => id.replace("*", ""))).toEqual(["n1", "n2"]);
});

it("asks which notebook goes beside a paper, and makes none by itself", async () => {
  await visit("/papers/p1", [paperTab("p1")]);
  await act(async () => paper().onNotebook(null, false));
  expect(sides()).toEqual(["p1", "choose*"]);
  expect([at(), openTabs().tabs]).toEqual(["/papers/p1", [paperTab("p1")]]);
  expect(page.querySelector(".nbChoice")?.textContent).toContain("Open existing");
  await click([...page.querySelectorAll("[role=option]")].find((each) => each.textContent?.includes("Notebook n2")));
  expect(sides()).toEqual(["p1", "n2*"]);
  expect(at()).toBe("/papers/p1?notebook=n2");
  await act(async () => paper().onCloseNotebook());
  expect([sides(), at()]).toEqual([["p1"], "/papers/p1"]);
  expect(openTabs().tabs).toContain("n2");
});

it("sends what comes from the paper to the notebook in view, and to no other that is kept ready", async () => {
  await visit("/notebooks/n1", ["n1", "n2", paperTab("p1")]);
  await click(tab("Notebook n2"));
  await click(tab("Paper p1"));
  expect(sides()).toEqual(["p1"]);
  expect([notebook("n1").away, notebook("n2").away]).toEqual([true, true]);
  await act(async () => paper().onNotebook("n1", true));
  expect(sides()).toEqual(["p1*", "n1"]);
  expect([notebook("n1").away, notebook("n2").away]).toEqual([false, true]);
});

it("follows a citation to the paper beside the notebook, which stays in use", async () => {
  await visit("/notebooks/n1", ["n1"]);
  await click(inSide("n1", "cite"));
  expect(sides()).toEqual(["p1", "n1*"]);
  expect(paper().arrival).toMatchObject({ page: 3, quote: "One" });
  // The same paper again, at another place: it is not opened anew.
  await act(async () => notebook("n1").onOpen({ paperId: "p1", page: 7, quote: null }));
  expect(paper().arrival).toMatchObject({ page: 7 });
  expect(seen.mounted.filter((id) => id === "p1")).toHaveLength(1);
});

it("keeps the notebook for a link from one paper to another, and the paper for a link to a notebook", async () => {
  await visit("/papers/p1?back=q%3Dx&notebook=n1", [paperTab("p1"), "n1"]);
  await click(inSide("p1", "cited"));
  expect(sides()).toEqual(["p2*", "n1"]);
  expect(paper().arrival).toMatchObject({ page: 4, quote: "Two", back: "/?q=x" });
  await click(inSide("p2", "noted"));
  expect(sides()).toEqual(["p2", "n2*"]);
});

/** The names in each tile of the row. */
const tiles = () => [...page.querySelectorAll(".tabTile")].map((tile) => [...tile.querySelectorAll(".openTab > button:first-child")].map((each) => each.textContent));
const menuOf = async (title: string, item: string) => {
  await act(async () => void tab(title)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })));
  await click([...page.querySelectorAll("[role=menuitem]")].find((each) => each.textContent!.startsWith(item)));
};
const drag = (type: string, element: Element) =>
  act(async () => {
    element.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { setData: () => undefined } }));
    await new Promise((done) => setTimeout(done, 5));
  });

it("joins the two in view, brings both back from another tab, and separates them", async () => {
  await visit("/papers/p1?notebook=n1", [paperTab("p1"), "n2", "n1"]);
  expect(tiles()).toEqual([["Paper p1", "Notebook n1"], ["Notebook n2"]]);
  await menuOf("Notebook n2", "Show alone");
  expect([sides(), at(), tiles()]).toEqual([["n2"], "/notebooks/n2", [["Paper p1", "Notebook n1"], ["Notebook n2"]]]);
  await click(tab("Notebook n1"));
  expect([sides(), at()]).toEqual([["p1", "n1*"], "/papers/p1?notebook=n1"]);
  await click(page.querySelector("[aria-label='Separate these two']"));
  expect([sides(), at(), tiles()]).toEqual([["n1"], "/notebooks/n1", [["Paper p1"], ["Notebook n1"], ["Notebook n2"]]]);
  expect(openTabs().pairs).toEqual([]);
});

it("shows a tab on the side it is dropped on, and lets go of it on Escape", async () => {
  await visit("/papers/p1?paper=p2", [paperTab("p1"), paperTab("p2"), "n1"]);
  const areas = () => [...page.querySelectorAll(".nbDrop > div")];
  await drag("dragstart", tab("Notebook n1")!);
  await drag("dragover", areas()[0]);
  expect(areas().map((area) => [area.className, area.textContent])).toEqual([["over", "Show here instead of “Paper p1”"], ["", "Show here instead of “Paper p2”"]]);
  // The browser ends a drag on Escape, and nothing has been dropped.
  await drag("dragend", tab("Notebook n1")!);
  expect([areas(), sides()]).toEqual([[], ["p1*", "p2"]]);
  await drag("dragstart", tab("Notebook n1")!);
  await drag("drop", areas()[1]);
  expect([areas(), sides(), at()]).toEqual([[], ["p1", "n1*"], "/papers/p1?notebook=n1"]);
  expect(tiles()).toEqual([["Paper p1", "Notebook n1"], ["Paper p2"]]);
  await drag("dragstart", tab("Paper p1")!);
  expect(areas()[1].textContent).toBe("Swap sides");
  await drag("drop", areas()[1]);
  expect(sides()).toEqual(["n1", "p1*"]);
});

it("offers the sides from the keyboard, for two notebooks as well", async () => {
  await visit("/notebooks/n1", ["n1", "n2"]);
  const other = tab("Notebook n2")!;
  other.focus();
  await act(async () => void other.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true })));
  const menu = page.querySelector("[role=menu]")!;
  expect(document.activeElement?.textContent).toBe("Show on the left");
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect([menu.isConnected, document.activeElement]).toEqual([false, other]);
  await menuOf("Notebook n2", "Show on the left");
  expect([sides(), at()]).toEqual([["n2*", "n1"], "/notebooks/n2?beside=n1"]);
});

it("closes a side and keeps its tab, and closes a tab with its side", async () => {
  await visit("/papers/p1?notebook=n1", [paperTab("p1"), "n1"]);
  await click(side("p1").querySelector("[aria-label='Close this side']"));
  expect([sides(), at()]).toEqual([["n1"], "/notebooks/n1"]);
  expect(openTabs().tabs).toEqual([paperTab("p1"), "n1"]);
  await click(page.querySelector("[aria-label='Close Notebook n1']"));
  expect([sides(), at()]).toEqual([["p1"], "/papers/p1"]);
  await click(page.querySelector("[aria-label='Close Paper p1']"));
  expect(router.push).toHaveBeenCalledWith("/?folder=f&tab=recent"); // its workspace
});

it("goes past a tab that has a window of its own when another is closed", async () => {
  await visit("/papers/p1", [paperTab("p2"), paperTab("p1")]);
  watchWindows();
  const other = new BroadcastChannel("intuitread.windows");
  const tell = async (type: string) => {
    other.postMessage({ type, name: "paper-p2" });
    await vi.waitFor(() => expect(hasWindow("paper-p2")).toBe(type === "here"));
  };
  await tell("here");
  await click(page.querySelector("[aria-label='Close Paper p1']"));
  expect(sides()).toEqual(["p1"]); // on the way to its workspace
  expect(router.push).toHaveBeenCalledWith("/?folder=f&tab=recent");
  await tell("gone");
  other.close();
});

it("opens the paper alone when the notebook that was beside it is gone", async () => {
  await visit("/papers/p1?notebook=deleted", [paperTab("p1")]);
  await vi.waitFor(() => expect(sides()).toEqual(["p1"]));
  expect(at()).toBe("/papers/p1");
});

it("shows the paper that a citation leads to on a phone, where one side is in view", async () => {
  window.innerWidth = 390;
  await visit("/notebooks/n1", ["n1"]);
  await click(inSide("n1", "cite"));
  expect(sides()).toEqual(["p1*", "n1"]);
});

it("has no tabs or folders in a window of its own, and leaves those of the other windows alone", async () => {
  await visit("/papers/p1?window=1", ["n2"]);
  expect(page.querySelector(".tabRow, .libSidebar")).toBeNull();
  await act(async () => paper().onNotebook("n1", false));
  expect([sides(), at()]).toEqual([["p1", "n1*"], "/papers/p1?window=1&notebook=n1"]);
  expect(openTabs().tabs).toEqual(["n2"]);
});

it("has the folders beside what is read, where another opens as a tab", async () => {
  const folder = (name: string) => [...page.querySelectorAll<HTMLElement>(".folderRow > button:first-child")].find((each) => each.textContent?.includes(name));
  const item = (title: string) => [...page.querySelectorAll<HTMLElement>(".treeItems a")].find((each) => each.textContent === title);
  await visit("/papers/q2", [paperTab("q2")]);
  expect(item("Paper q2")?.getAttribute("aria-current")).toBe("page"); // its folder is unfolded
  await click(item("Paper q2")!);
  expect(sides()).toEqual(["q2"]);
  await click(folder("Folder inside g")!);
  expect(router.push).toHaveBeenCalledWith("/?folder=inside+g");
  await click([...page.querySelectorAll<HTMLElement>(".homeLink button")][0]);
  expect(router.push).toHaveBeenCalledWith("/?folder=g&tab=recent");
});

it("hides the folders and keeps them hidden", async () => {
  await visit("/papers/p1", [paperTab("p1")]);
  await click(page.querySelector(".sidebarHide"));
  expect(document.documentElement.dataset.sidebar).toBe("closed");
  expect(window.localStorage.getItem("intuitread.sidebar")).toBe("closed");
  await click(page.querySelector(".sidebarShow"));
  expect([document.documentElement.dataset.sidebar, window.localStorage.getItem("intuitread.sidebar")]).toEqual([undefined, null]);
});

it("has the tabs of one research at a time, and those of the other again on the way back", async () => {
  const names = () => [...page.querySelectorAll(".openTab > button:first-child")].map((each) => each.textContent);
  await visit("/papers/p1", [paperTab("p1"), paperTab("q1"), "n1", paperTab("q2")]);
  expect(names()).toEqual(["Paper p1", "Notebook n1"]);
  await act(async () => window.history.pushState(null, "", "/papers/q1"));
  expect(names()).toEqual(["Paper q1", "Paper q2"]);
  // Closing one goes to another of the same research, not to what was used last elsewhere.
  await click(page.querySelector(`[aria-label="Close Paper q1"]`));
  expect(sides()).toEqual(["q2"]);
  await act(async () => window.history.pushState(null, "", "/papers/p1"));
  expect(names()).toEqual(["Paper p1", "Notebook n1"]);
  expect(openTabs().tabs).toContain(paperTab("q2"));
});
