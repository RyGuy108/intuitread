// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME, isThemeChoice, readThemeChoice, resolveTheme, THEME_BOOT_SCRIPT, THEME_KEY } from "./theme";

afterEach(() => vi.unstubAllGlobals());

describe("themes", () => {
  it("follows the system setting only for Match system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("parchment", true)).toBe("parchment");
    expect(resolveTheme("light", true)).toBe("light");
  });

  it("rejects unknown saved values", () => {
    expect(isThemeChoice("parchment")).toBe(true);
    expect(isThemeChoice("sepia")).toBe(false);
    expect(isThemeChoice(null)).toBe(false);
  });

  it("starts dark, and keeps what a reader chose", () => {
    const root = document.documentElement;
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    // What is saved, and the attribute that the page then has.
    for (const [saved, theme] of [[null, "dark"], ["sepia", "dark"], ["light", null], ["parchment", "parchment"], ["dark", "dark"], ["system", null]] as const) {
      localStorage.clear();
      if (saved) localStorage.setItem(THEME_KEY, saved);
      root.setAttribute("data-theme", DEFAULT_THEME); // as the page is sent
      new Function(THEME_BOOT_SCRIPT)();
      expect(root.getAttribute("data-theme"), String(saved)).toBe(theme);
      expect(readThemeChoice()).toBe(isThemeChoice(saved) ? saved : "dark");
    }
  });

  it("ships a boot script that parses", () => {
    expect(() => new Function(THEME_BOOT_SCRIPT)).not.toThrow();
  });
});
