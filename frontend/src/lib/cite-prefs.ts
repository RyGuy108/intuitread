"use client";

import { useSyncExternalStore } from "react";

import { LATEX_COMMANDS } from "./citation";
import { allStyles } from "./cite-styles";

/** How this reader cites: remembered in the browser and shared by every Cite control. */
export interface CitePrefs {
  style: string;
  command: string;
  dialect: "bibtex" | "biblatex";
}

const KEY = "intuitread.cite";
const DEFAULTS: CitePrefs = { style: "apa", command: "cite", dialect: "bibtex" };
const listeners = new Set<() => void>();
let cached: CitePrefs | null = null;

function read(): CitePrefs {
  if (cached) return cached;
  let saved: Partial<CitePrefs> = {};
  try {
    saved = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Partial<CitePrefs>;
  } catch {
    // unreadable settings: use the defaults
  }
  cached = {
    style: allStyles().some((s) => s.id === saved.style) ? saved.style! : DEFAULTS.style,
    command: LATEX_COMMANDS.some((c) => c.id === saved.command) ? saved.command! : DEFAULTS.command,
    dialect: saved.dialect === "biblatex" ? "biblatex" : "bibtex",
  };
  return cached;
}

export function setCitePrefs(patch: Partial<CitePrefs>): void {
  cached = { ...read(), ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    // private browsing: the choice lasts until the page is closed
  }
  listeners.forEach((listener) => listener());
}

export function useCitePrefs(): CitePrefs {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    () => DEFAULTS,
  );
}
