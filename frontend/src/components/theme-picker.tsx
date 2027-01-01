"use client";

import { useEffect, useState } from "react";
import { applyTheme, DEFAULT_THEME, readThemeChoice, resolveTheme, THEME_KEY, THEMES, type ThemeChoice } from "@/lib/theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** A theme select. `compact` hides the text label (the reader toolbar), keeping an aria-label. */
export function ThemePicker({ compact = false }: { compact?: boolean }) {
  // Starts as the default on the server and in the first client render, then picks up the saved choice.
  const [choice, setChoice] = useState<ThemeChoice>(DEFAULT_THEME);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after mount
    setChoice(readThemeChoice());
  }, []);

  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const sync = () => applyTheme(resolveTheme(readThemeChoice(), media.matches));
    media.addEventListener("change", sync);
    // Another tab changed the theme.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_KEY) return;
      setChoice(readThemeChoice());
      sync();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  function choose(next: ThemeChoice) {
    setChoice(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage can be blocked; the theme still applies for this page.
    }
    applyTheme(resolveTheme(next, window.matchMedia(DARK_QUERY).matches));
  }

  return (
    <label className={`themePicker ${compact ? "compact" : ""}`} title="Theme">
      <span className={compact ? "visuallyHidden" : "toolbarLabel"}>Theme</span>
      <select value={choice} onChange={(event) => choose(event.target.value as ThemeChoice)}>
        {THEMES.map((theme) => (
          <option key={theme.value} value={theme.value}>
            {theme.label}
          </option>
        ))}
      </select>
    </label>
  );
}
