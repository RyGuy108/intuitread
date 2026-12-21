import { describe, expect, it } from "vitest";
import { isThemeChoice, resolveTheme, THEME_BOOT_SCRIPT } from "./theme";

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

  it("ships a boot script that parses", () => {
    expect(() => new Function(THEME_BOOT_SCRIPT)).not.toThrow();
  });
});
