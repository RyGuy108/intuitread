// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { shortcutGroups, shortcutOf, withKey } from "./shortcuts";

function press(key: string, more: KeyboardEventInit = {}, html = "<p>text</p>") {
  document.body.innerHTML = html;
  let id: ReturnType<typeof shortcutOf> = null;
  const listener = (event: KeyboardEvent) => (id = shortcutOf(event));
  window.addEventListener("keydown", listener, { once: true });
  (document.querySelector("[data-target]") ?? document.body.firstElementChild)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...more }));
  return id;
}

describe("shortcutOf", () => {
  it("knows the keys there were before", () => {
    expect(["v", "s", "n", "c", "f", "]"].map((key) => press(key))).toEqual(["select", "snip", "notebook", "cite", "find", "panel"]);
  });

  it("knows the keys for selected text, pages and what can be shown", () => {
    expect(["e", "h", "a", "j", "k", "m", "o", "g", "?"].map((key) => press(key))).toEqual([
      "explain", "highlight", "note", "next", "previous", "margin", "outline", "figures", "shortcuts",
    ]);
  });

  it("tells a letter with Shift from the letter, also with Caps Lock on", () => {
    expect(press("C", { shiftKey: true })).toBe("citeText");
    expect(press("N", { shiftKey: true })).toBe("keepText");
    expect(press("C")).toBe("cite");
    expect(press("?", { shiftKey: true })).toBe("shortcuts");
  });

  it("leaves the browser's own shortcuts alone", () => {
    for (const key of ["c", "n", "f", "s", "a", "h", "j", "o"]) {
      expect(press(key, { ctrlKey: true })).toBeNull();
      expect(press(key, { metaKey: true })).toBeNull();
      expect(press(key, { altKey: true })).toBeNull();
    }
  });

  it("takes a ] that is typed with Alt, as on a German Mac keyboard", () => {
    expect(press("]", { altKey: true })).toBe("panel");
  });

  it.each([
    "<input data-target>",
    "<textarea data-target></textarea>",
    "<select data-target></select>",
    '<div contenteditable="true"><p data-target>note</p></div>',
    '<div role="dialog"><button data-target>Close</button></div>',
    '<div role="menu"><button data-target>Copy text</button></div>',
  ])("does nothing in %s", (html) => {
    for (const key of ["e", "h", "a", "j", "k", "m", "o", "n", "c", "?"]) expect(press(key, {}, html)).toBeNull();
  });

  it("goes on turning pages while a key is held, and does nothing else twice", () => {
    expect(press("j", { repeat: true })).toBe("next");
    expect(press("m", { repeat: true })).toBeNull();
  });
});

describe("the list of shortcuts", () => {
  it("has every key once, with what it does", () => {
    const all = shortcutGroups("Ctrl").flatMap((group) => group.keys);
    const keys = all.map((each) => each.keys.join("+"));
    expect(new Set(keys).size).toBe(keys.length);
    expect(all.every((each) => each.label)).toBe(true);
    expect(keys).toEqual(expect.arrayContaining(["E", "Shift+C", "J", "?", "Ctrl+P", "Ctrl+0"]));
  });

  it("gives a button's hint the same key", () => {
    expect(withKey("Copy or cite", "citeText")).toBe("Copy or cite (Shift+C)");
    expect(withKey("Hide panel", "panel")).toBe("Hide panel (])");
  });
});
