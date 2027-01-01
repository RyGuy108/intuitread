import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Folder, PaperInTeam } from "@/lib/api";

import { PathBar, pathsOf } from "./folder-trail";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { PanelRail } from "./side-panel";

const folder = (id: string, name: string, parent_id: string | null = null) => ({ id, name, parent_id }) as Folder;
const FOLDERS = [folder("a", "Hinduism Benchmark"), folder("b", "Comparative", "a"), folder("c", "Sources", "b"), folder("d", "Islam", "c")];
const PLACE = { team_name: "Lab", folder_name: "Reading group", team_paper: { folder_id: "t1" } } as PaperInTeam;
const buttons = (html: string) => [...html.matchAll(/aria-label="([^"]*)" title/g)].map((match) => match[1]);

describe("the path over a paper's title", () => {
  it("links every level, with the path to it on hover, and marks only those in between to give way first", () => {
    const [path] = pathsOf(FOLDERS, "d", []);
    const html = renderToStaticMarkup(createElement(PathBar, { path }));
    expect([...html.matchAll(/title="([^"]*)" href="([^"]*)"/g)].map((match) => [match[2], match[1]])).toEqual([
      ["/?folder=a", "Hinduism Benchmark"],
      ["/?folder=b", "Hinduism Benchmark › Comparative"],
      ["/?folder=c", "Hinduism Benchmark › Comparative › Sources"],
      ["/?folder=d", "Hinduism Benchmark › Comparative › Sources › Islam"],
    ]);
    expect(html.match(/<li class="middle">/g)).toHaveLength(2);
    expect(html.match(/pathArrow/g)).toHaveLength(3);
  });

  it("has a path for each team folder, or the library when the paper is nowhere yet", () => {
    expect(pathsOf(FOLDERS, "a", [PLACE]).map((path) => path.map((level) => level.name))).toEqual([["Hinduism Benchmark"], ["Lab", "Reading group"]]);
    expect(pathsOf([], null, []).map((path) => path[0].name)).toEqual(["Library"]);
    // The folders are still on their way: not "Library" for a moment.
    expect(pathsOf([], "a", [])).toEqual([]);
  });
});

describe("the strip of the closed side panel", () => {
  const rail = (team: boolean) => renderToStaticMarkup(createElement(PanelRail, { tab: "ask", team, dock: "right", onTab: () => undefined, onHide: () => undefined }));

  it("has a button for each tab, and one cross", () => {
    expect(buttons(rail(false))).toEqual(["Open Overview", "Open Guide", "Open Find", "Open Ask", "Open Notes", "Hide the side panel"]);
    expect(buttons(rail(true))).toContain("Open Team");
  });
});

describe("the list of shortcuts", () => {
  it("shows the keys with what they do", () => {
    const html = renderToStaticMarkup(createElement(ShortcutsDialog, { command: "Ctrl", onClose: () => undefined }));
    expect(html).toContain("<dt>Copy or cite it</dt><dd><kbd>Shift</kbd><kbd>C</kbd></dd>");
    expect(html).toContain("<dt>Next page</dt><dd><kbd>J</kbd></dd>");
  });
});
