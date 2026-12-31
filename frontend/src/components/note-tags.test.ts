// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { NoteToolbar, NoteToolsProvider, type NoteTools } from "./note-tags";

afterEach(() => vi.unstubAllGlobals());

it("asks which notebook a note is pinned to first, and pins nothing without an answer", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const pinned: string[] = [];
  const changes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url, "http://localhost");
    if (init?.method && init.method !== "GET") {
      changes.push(`${init.method} ${pathname}`);
      pinned.push(pathname.split("/").at(-1)!);
    }
    return new Response(JSON.stringify(pathname.includes("/pins") ? { note_ids: pinned } : []), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  const nothing = () => undefined;
  let answer: string | null = null;
  const show = (notebookId: string | null) => {
    const tools: NoteTools = { notebookId, notebookTitle: "Log", onTags: nothing, onError: nothing, onChoose: async () => answer, onAdd: nothing, usesOf: () => [], onUse: nothing };
    return act(async () => root.render(createElement(NoteToolsProvider, { value: tools }, createElement(NoteToolbar, { id: "note", kind: "margin", tags: [] }))));
  };
  const pin = () => page.querySelector<HTMLButtonElement>("button[aria-pressed]")!;

  await show(null);
  await act(async () => pin().click());
  expect(changes).toEqual([]);
  expect(pin().disabled).toBe(false);

  answer = "log";
  await act(async () => pin().click());
  expect(changes).toEqual([expect.stringMatching(/^PUT .*\/notebooks\/log\/pins\/note$/)]);
  await show("log");
  expect(pin().getAttribute("aria-pressed")).toBe("true");
  await act(async () => root.unmount());
  page.remove();
});
