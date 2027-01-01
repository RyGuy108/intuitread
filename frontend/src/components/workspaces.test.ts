// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Folder } from "@/lib/api";

import { SettingsDialog, type SettingsPage } from "./settings-dialog";
import { DeleteFolderDialog, WorkspaceSwitcher } from "./workspaces";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  client: new Proxy({}, { get: () => () => new Promise(() => undefined) }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const workspace = (id: string, name: string, team_id: string | null = null) => ({ id, name, parent_id: null, team_id, topic: null }) as Folder;
const THESIS = workspace("thesis", "Thesis");
const FIRST = workspace("first", "Unnamed workspace");
const LAB = workspace("lab", "Lab", "t");
const nothing = () => undefined;

let page: HTMLElement;
let root: Root;
beforeEach(() => {
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
});

const press = (button: HTMLElement) => act(async () => button.click());
const labelled = (label: string) => page.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const named = (text: string) => [...page.querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent?.startsWith(text))!;

async function openSwitcher(workspaces: Folder[], given: Partial<React.ComponentProps<typeof WorkspaceSwitcher>> = {}) {
  const props = { workspaces, current: "thesis", name: "Thesis", canTeam: true, takesIn: () => ({}), onOpen: nothing, onNew: nothing, onNewTeam: nothing, onPeople: nothing, onEdit: nothing, onDelete: nothing };
  await act(async () => root.render(createElement(WorkspaceSwitcher, { ...props, ...given })));
  await press(page.querySelector<HTMLButtonElement>(".workspaceButton")!);
}

it("edits or deletes any workspace from the three dots beside it, without opening it", async () => {
  const onOpen = vi.fn();
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  await openSwitcher([THESIS, FIRST], { onOpen, onEdit, onDelete });
  await press(labelled("Edit or delete Unnamed workspace"));
  await press(named("Edit"));
  expect(onEdit).toHaveBeenCalledWith(FIRST);
  expect(page.querySelector("[role=menu]")).toBeNull();

  await press(page.querySelector<HTMLButtonElement>(".workspaceButton")!);
  await press(labelled("Edit or delete Unnamed workspace"));
  await press(named("Delete"));
  expect(onDelete).toHaveBeenCalledWith(FIRST);
  expect(onOpen).not.toHaveBeenCalled();
});

it("keeps the last workspace of one's own, and leaves a team's to its settings", async () => {
  const onPeople = vi.fn();
  await openSwitcher([THESIS, LAB], { onPeople });
  await press(labelled("Edit or delete Thesis"));
  expect(named("Delete").disabled).toBe(true);
  await press(labelled("Edit or delete Lab"));
  await press(named("People and settings"));
  expect(onPeople).toHaveBeenCalledWith("t");
});

it("says where what is in a deleted workspace goes", async () => {
  const onDelete = vi.fn();
  await act(async () => root.render(createElement(DeleteFolderDialog, { folder: FIRST, inner: 0, others: [THESIS, LAB], onDelete, onClose: nothing })));
  expect([...page.querySelectorAll("option")].map((each) => each.textContent)).toEqual(["Thesis", "Lab"]);
  await press(named("Delete workspace"));
  expect(onDelete).toHaveBeenCalledWith("thesis");
});

it("goes from page to page of the settings by the names at the left", async () => {
  const onPage = vi.fn();
  const show = (open: SettingsPage | null) =>
    act(async () => root.render(createElement(SettingsDialog, { account: null, connections: [], onConnections: nothing, page: open, onPage, onClose: nothing })));
  await show(null);
  // Nobody is signed in, and nothing can be connected: there is no page for either.
  expect([...page.querySelectorAll(".settingsNav button")].map((each) => each.textContent)).toEqual(["Appearance", "Note tags", "AI model"]);
  expect(page.querySelector(".settingsPage h3")!.textContent).toBe("Appearance");
  await press(named("Note tags"));
  expect(onPage).toHaveBeenCalledWith("tags");
  await show("tags");
  expect(page.querySelector("[aria-current=page]")!.textContent).toBe("Note tags");
  expect(page.querySelector(".settingsPage h3")!.textContent).toBe("Note tags");
});
