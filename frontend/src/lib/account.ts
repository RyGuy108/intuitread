"use client";

import { useSyncExternalStore } from "react";

import { client, whenSignedOut, type Account } from "./api";
import { forgetTyped } from "./typed";

// Who is signed in, shared by everything on the page.
let current: Account | null = null;
const listeners = new Set<() => void>();

/** Set in this browser while the library was open to it last time, so that it need not wait to be told. */
const OPEN_KEY = "intuitread.library-open";

export const mustSignIn = (account: Account) => account.on && !account.user;

/** The last person signed in on this page. */
let person: string | null = null;

export function setAccount(next: Account): void {
  const before = person;
  person = next.user?.id ?? person;
  current = next;
  try {
    if (mustSignIn(next)) window.localStorage.removeItem(OPEN_KEY);
    else window.localStorage.setItem(OPEN_KEY, "yes");
  } catch {
    // Without storage the page asks first each time.
  }
  // Titles, credits and opened papers are kept in memory: someone else starts with a fresh page.
  if (before && person !== before) window.location.replace("/");
  for (const listener of listeners) listener();
}

export function wasOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "yes";
  } catch {
    return false;
  }
}

export async function loadAccount(): Promise<void> {
  setAccount(await client.account());
}

/** Nobody is signed in any more: here, or in another tab. */
export function signedOut(): void {
  forgetTyped();
  setAccount({
    ...(current ?? { available: true, invited_only: false, sends_mail: false, google: false }),
    notice: null,
    on: true,
    user: null,
    takes_over: false,
    can_turn_off: false,
    owner: false,
  });
}
whenSignedOut(signedOut);

/** What Google said has been read. */
export function noticeRead(): void {
  if (current?.notice) setAccount({ ...current, notice: null });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Null until the server has said. */
export const useAccount = (): Account | null => useSyncExternalStore(subscribe, () => current, () => null);

/** What the MCP server's entry in Claude's settings needs, to go inside "intuitread". */
export const keySetting = (secret: string): string => `"env": { "INTUITREAD_API_KEY": "${secret}" }`;

/** One or two letters that stand for a person. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((word) => [...word][0].toUpperCase()).join("") || "?";
}
