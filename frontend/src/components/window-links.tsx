"use client";

import { useEffect } from "react";

import { hasWindow, isAlone, linkTarget, openPaperWindow, showHere, showMainWindow, watchWindows } from "@/lib/windows";

/**
 * Sends a click on a link to the window it belongs in. A paper that has its own window is shown
 * there, at the passage the link names. A window that has one paper to itself keeps it: another
 * paper opens in its own window, and the library shows in the main one.
 */
export function WindowLinks() {
  useEffect(() => {
    watchWindows();
    function onClick(event: MouseEvent) {
      // With a key held, the browser's own new tab or window is what was asked for.
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
      const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]");
      if (!link || link.target || link.hasAttribute("download")) return;
      const target = linkTarget(link.href, window.location.origin);
      if (!target) return;
      const { paperId, place } = target;
      const alone = isAlone(window.location.search);
      if (!alone && (!paperId || !hasWindow(paperId))) return;
      event.preventDefault();
      if (paperId && showHere(paperId, place)) return;
      const path = link.href.slice(window.location.origin.length);
      if (!(paperId ? openPaperWindow(paperId, place) : showMainWindow(path))) window.location.assign(link.href);
    }
    // Before the app's own links, which leave alone a click that has been answered.
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
