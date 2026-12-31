import { useCallback, useState } from "react";

/**
 * What is typed into a question or draft box, kept in this tab until it is sent, so a refresh or
 * a step back doesn't throw it away.
 */
const PREFIX = "intuitread.typed.";

export function readTyped(key: string): string {
  try {
    return window.sessionStorage.getItem(PREFIX + key) ?? "";
  } catch {
    return ""; // storage is blocked, or this is the server
  }
}

export function keepTyped(key: string, text: string): void {
  try {
    if (text.trim()) window.sessionStorage.setItem(PREFIX + key, text);
    else window.sessionStorage.removeItem(PREFIX + key);
  } catch {
    // storage is full or blocked: the text is still on screen
  }
}

/** Whoever uses this tab next may be someone else. */
export function forgetTyped(): void {
  try {
    for (const key of Object.keys(window.sessionStorage)) if (key.startsWith(PREFIX)) window.sessionStorage.removeItem(key);
  } catch {
    // nothing was kept
  }
}

/** useState for a text that outlives a refresh. A `prefill` goes before what was typed. */
export function useTyped(key: string, prefill?: string): [string, (next: string | ((now: string) => string)) => void] {
  const [text, setText] = useState(() => prefill ?? readTyped(key));
  const set = useCallback(
    (next: string | ((now: string) => string)) =>
      setText((now) => {
        const text = typeof next === "function" ? next(now) : next;
        keepTyped(key, text);
        return text;
      }),
    [key],
  );
  return [text, set];
}
