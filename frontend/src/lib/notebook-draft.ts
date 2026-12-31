import type { DraftCheckRequest } from "./api";

/** How a notebook gets to "Check a draft": through this browser tab, so that nothing runs by itself. */
const KEY = "intuitread.draft-from-notebook";

export function handDraft(draft: DraftCheckRequest): void {
  window.sessionStorage.setItem(KEY, JSON.stringify(draft));
}

export function handedDraft(): DraftCheckRequest | null {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as DraftCheckRequest | null;
  } catch {
    return null; // on the server, or storage is blocked
  }
}

export function forgetHandedDraft(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // nothing was kept then
  }
}
