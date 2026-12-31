// App themes. The chosen theme lives in localStorage and is applied as `data-theme` on <html>;
// light is the default and carries no attribute. An inline script in the root layout applies the
// saved choice before the first paint, so a reload never flashes the wrong theme.

export const THEMES = [
  { value: "light", label: "Light" },
  { value: "parchment", label: "Parchment" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Match system" },
] as const;

export type ThemeChoice = (typeof THEMES)[number]["value"];
export type AppliedTheme = Exclude<ThemeChoice, "system">;

export const THEME_KEY = "intuitread.theme";

/** Browser chrome color (address bar, iOS status bar) for each applied theme. */
const THEME_COLORS: Record<AppliedTheme, string> = {
  light: "#f7f7f6",
  parchment: "#eebd89",
  dark: "#161618",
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
export const THEME_BOOT_SCRIPT = `(function(){var u=navigator.userAgent;if(u.indexOf("IntuitRead/")>=0)document.documentElement.setAttribute("data-app",/Mac/.test(u)?"mac":"other");try{var c=localStorage.getItem(${JSON.stringify(THEME_KEY)});var t=c==="system"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):c;if(t==="parchment"||t==="dark")document.documentElement.setAttribute("data-theme",t);var m=document.querySelector('meta[name="theme-color"]');var k=${JSON.stringify(THEME_COLORS)};if(m&&k[t])m.setAttribute("content",k[t]);}catch(e){}})();`;

export function readThemeChoice(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return isThemeChoice(saved) ? saved : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(theme: AppliedTheme) {
  const root = document.documentElement;
  if (theme === "light") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
}
