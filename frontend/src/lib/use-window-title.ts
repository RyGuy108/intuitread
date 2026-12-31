"use client";

import { useEffect } from "react";

/** Names the window after what it shows, which tells several apart in the system's list of them. */
export function useWindowTitle(title: string | undefined): void {
  useEffect(() => {
    if (!title) return;
    const name = `${title} - IntuitRead`;
    const put = () => void (document.title !== name && (document.title = name));
    put();
    // The page's own title, the same for every page, can arrive after this one.
    const watch = new MutationObserver(put);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      document.title = "IntuitRead";
    };
  }, [title]);
}
