import type { DraftCheckRequest } from "./api";

/** How a notebook gets to "Check a draft": through this browser, so that nothing runs by itself. */
const KEY = "intuitread.draft-from-notebook";

/** From a window of its own, the notebook hands it to another window. */
export function handDraft(draft: DraftCheckRequest, toOtherWindow = false): void {
  (toOtherWindow ? window.localStorage : window.sessionStorage).setItem(KEY, JSON.stringify(draft));
}

export function handedDraft(): DraftCheckRequest | null {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? window.localStorage.getItem(KEY) ?? "null") as DraftCheckRequest | null;
  } catch {
    return null; // on the server, or storage is blocked
  }
}

export function forgetHandedDraft(): void {
  try {
    window.sessionStorage.removeItem(KEY);
    window.localStorage.removeItem(KEY);
  } catch {
    // nothing was kept then
  }
}
