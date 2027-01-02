// App themes. The chosen theme lives in localStorage and is applied as `data-theme` on <html>;
// light carries no attribute. Dark is the default, which the page is sent with. An inline script in
// the root layout applies the saved choice, and whether the sidebar is closed and how wide the sides are, before the first paint, so a reload never flashes the wrong theme.

import { SIDES } from "./side-width";
import { SIDEBAR_KEY } from "./sidebar";

export const THEMES = [
  { value: "light", label: "Light" },
  { value: "parchment", label: "Parchment" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Match system" },
] as const;

export type ThemeChoice = (typeof THEMES)[number]["value"];
export type AppliedTheme = Exclude<ThemeChoice, "system">;

export const THEME_KEY = "intuitread.theme";

/** Until the reader chooses one. */
export const DEFAULT_THEME = "dark" satisfies AppliedTheme;

/** Browser chrome color (address bar, iOS status bar) for each applied theme. */
export const THEME_COLORS: Record<AppliedTheme, string> = {
  light: "#f7f7f6",
  parchment: "#d5c4a6",
  dark: "#0a0a0b",
};

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return THEMES.some((theme) => theme.value === value);
}

export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): AppliedTheme {
  if (choice === "system") return prefersDark ? "dark" : "light";
  return choice;
}

/**
 * Runs inline in <head> before the page paints. It also says that this is the desktop app, whose
 * window has no title bar of its own (see desktop.css). Kept free of imports and in sync with
 * `resolveTheme` and `applyTheme` by hand; it must never throw (private mode can block storage).
 */
export const THEME_BOOT_SCRIPT = `(function(){var u=navigator.userAgent;if(u.indexOf("IntuitRead/")>=0)document.documentElement.setAttribute("data-app",/Mac/.test(u)?"mac":"other");try{if(localStorage.getItem(${JSON.stringify(SIDEBAR_KEY)})==="closed")document.documentElement.setAttribute("data-sidebar","closed");${JSON.stringify(Object.values(SIDES).map(({ key, variable }) => [key, variable]))}.forEach(function(s){var w=parseInt(localStorage.getItem(s[0]),10);if(w>0)document.documentElement.style.setProperty(s[1],w+"px")});var c=localStorage.getItem(${JSON.stringify(THEME_KEY)});var t=c==="system"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):c;var k=${JSON.stringify(THEME_COLORS)};if(!k[t])t=${JSON.stringify(DEFAULT_THEME)};if(t==="light")document.documentElement.removeAttribute("data-theme");else document.documentElement.setAttribute("data-theme",t);var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",k[t]);}catch(e){}})();`;

export function readThemeChoice(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return isThemeChoice(saved) ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function applyTheme(theme: AppliedTheme) {
  const root = document.documentElement;
  if (theme === "light") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
}
