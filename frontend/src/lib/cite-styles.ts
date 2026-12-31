"use client";

import { useSyncExternalStore } from "react";

import { STYLES, type CiteStyle } from "./citation";

/**
 * Citation styles beyond the eight that come with the app: any of the 10,000 journals and
 * universities in the official Citation Style Language collection, or a .csl file of the reader's
 * own. The list of names is a file of ours; a style is fetched from the collection when it is
 * chosen, then kept in the browser so that it works offline.
 */
export interface AddedStyle extends CiteStyle {
  /** The style in the collection that sets the rules, which a journal often shares with others. */
  base: string;
  xml: string;
}

/** The version of the collection that index.tsv lists. Change both together: see scripts/build-style-index.mjs. */
const STYLES_COMMIT = "2a39500167b12145dd8855872ddaabea2c710623";
const COLLECTION = `https://raw.githubusercontent.com/citation-style-language/styles/${STYLES_COMMIT}`;

const KEY = "intuitread.cite.styles";
/** A style is up to 250 KB, and a browser keeps about 5 MB for the whole app. */
const MAX_ADDED = 8;
export const MAX_STYLE_BYTES = 512 * 1024;

const listeners = new Set<() => void>();
let cached: AddedStyle[] | null = null;
const NONE: AddedStyle[] = [];

const isStyle = (value: unknown): value is AddedStyle => {
  const style = value as AddedStyle | null;
  return !!style && [style.id, style.label, style.base, style.xml].every((field) => typeof field === "string");
};

export function addedStyles(): AddedStyle[] {
  if (cached) return cached;
  if (typeof window === "undefined") return NONE;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    cached = Array.isArray(saved) ? saved.filter(isStyle) : [];
  } catch {
    cached = [];
  }
  return cached;
}

/** Keep a style, newest first. The oldest go when there are too many or the browser has no room. */
export function keepStyle(style: AddedStyle): void {
  let next = [style, ...addedStyles().filter((other) => other.id !== style.id)].slice(0, MAX_ADDED);
  cached = next;
  while (next.length) {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
      break;
    } catch {
      next = next.slice(0, -1); // no room, or private browsing: it still lasts until the page is closed
    }
  }
  listeners.forEach((listener) => listener());
}

export const allStyles = (): CiteStyle[] => [...STYLES, ...addedStyles()];
export const findStyle = (id: string): CiteStyle => allStyles().find((style) => style.id === id) ?? STYLES[0];

export function useAddedStyles(): AddedStyle[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    addedStyles,
    () => NONE,
  );
}

/** A line of index.tsv. */
export interface ListedStyle {
  id: string;
  title: string;
  /** The style whose rules it uses, when it has none of its own. */
  parent?: string;
}

export function parseIndex(text: string): ListedStyle[] {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, title, parent] = line.split("\t");
      return parent ? { id, title, parent } : { id, title };
    });
}

let index: Promise<ListedStyle[]> | null = null;

export function styleIndex(): Promise<ListedStyle[]> {
  index ??= fetch("/csl/index.tsv").then(async (response) => {
    if (!response.ok) throw new Error("The list of styles could not be loaded.");
    return parseIndex(await response.text());
  });
  index.catch(() => (index = null));
  return index;
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Searched again at every key: 10,000 names are worth making plain only once.
const names = new WeakMap<ListedStyle, { name: string; id: string }>();
function namesOf(style: ListedStyle) {
  let known = names.get(style);
  // The file's name often has the initials: "american-medical-association", "apa".
  if (!known) names.set(style, (known = { name: ` ${plain(style.title)}`, id: ` ${style.id.replace(/-/g, " ")}` }));
  return known;
}

/** The styles whose name has every word typed. The name itself comes first, then names that start
 * with it, then the rest, the shorter first. */
export function searchStyles(styles: ListedStyle[], query: string, limit = 40): ListedStyle[] {
  const wanted = plain(query);
  if (!wanted) return [];
  const words = wanted.split(" ");
  const ranked: Array<[number, ListedStyle]> = [];
  for (const style of styles) {
    const { name, id } = namesOf(style);
    if (!words.every((word) => name.includes(` ${word}`) || id.includes(` ${word}`))) continue;
    const rank = name === ` ${wanted}` ? 0 : name.startsWith(` ${wanted}`) ? 1 : 2;
    ranked.push([rank, style]);
  }
  return ranked
    .sort(([a, x], [b, y]) => a - b || x.title.length - y.title.length || x.title.localeCompare(y.title))
    .slice(0, limit)
    .map(([, style]) => style);
}

async function fetchXml(id: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${COLLECTION}/${encodeURIComponent(id)}.csl`);
  } catch {
    throw new Error("The style could not be fetched. Check your connection and try again.");
  }
  if (!response.ok) throw new Error("The style could not be fetched. Try again in a moment.");
  return response.text();
}

/** What a .csl file says about itself. */
export function readStyle(xml: string): { title: string; numeric: boolean; parent: string | null; complete: boolean } | null {
  if (!/<style\b[^>]{0,2000}\bxmlns=["']http:\/\/purl\.org\/net\/xbiblio\/csl["']/.test(xml)) return null;
  const title = /<title\b[^>]{0,500}>([\s\S]{0,1000}?)<\/title>/.exec(xml)?.[1] ?? "";
  const link = /<link\b[^>]{0,500}\brel=["']independent-parent["'][^>]{0,500}>/.exec(xml)?.[0];
  return {
    title: title
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim(),
    numeric: /citation-format=["']numeric["']/.test(xml),
    parent: (link && /href=["'][^"']*\/([^"'/]+)["']/.exec(link)?.[1]) ?? null,
    complete: /<citation\b/.test(xml) && /<bibliography\b/.test(xml),
  };
}

/** Fetch a style of the collection. The styles that come with the app are not fetched again. */
export async function fetchStyle(listed: ListedStyle): Promise<CiteStyle | AddedStyle> {
  const own = STYLES.find((style) => style.id === listed.id);
  if (own) return own;
  const base = listed.parent ?? listed.id;
  const xml = await fetchXml(base);
  const about = readStyle(xml);
  if (!about) throw new Error("The style could not be read. Try another one.");
  if (!about.complete) throw new Error(`${listed.title} has no reference list, only footnotes, so it can't be used here.`);
  return { id: listed.id, label: listed.title, numeric: about.numeric, base, xml };
}

/** Read a .csl file of the reader's own. */
export async function styleFromFile(file: File): Promise<AddedStyle> {
  if (file.size > MAX_STYLE_BYTES) throw new Error("This file is too large to be a citation style.");
  let xml = await file.text();
  let about = readStyle(xml);
  if (!about) throw new Error("This is not a citation style. Choose a .csl file, such as one from the Zotero style repository.");
  const { title, parent } = about;
  const label = title || file.name.replace(/\.(csl|xml)$/i, "");
  if (!about.complete) {
    if (!parent) throw new Error("This style has no rules for a reference list, so it can't be used here.");
    xml = await fetchXml(parent);
    about = readStyle(xml);
    if (!about?.complete) throw new Error("The style that this file refers to could not be read.");
  }
  // The same file again replaces the copy that is kept.
  return { id: `file-${label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}`, label, numeric: about.numeric, base: "", xml };
}
