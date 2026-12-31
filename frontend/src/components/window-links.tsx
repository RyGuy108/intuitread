"use client";

import { useEffect } from "react";

import { hasWindow, isAlone, leaveTo, linkTarget, openNotebookWindow, showPaper, watchWindows, windowOf } from "@/lib/windows";

/**
 * Sends a click on a link to the window it belongs in. A paper or a notebook that has its own window
 * is shown there, a paper at the passage the link names. A window that has one to itself keeps it:
 * another opens in its own window, and the library shows in the main one.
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
      const { paperId, notebookId, place } = target;
      const name = windowOf(target);
      if (!isAlone(window.location.search) && !(name && hasWindow(name))) return;
      event.preventDefault();
      const path = link.href.slice(window.location.origin.length);
      const shown = paperId ? showPaper(paperId, place) === "shown" : notebookId ? openNotebookWindow(notebookId) : leaveTo(path);
      if (!shown) window.location.assign(link.href);
    }
    // Before the app's own links, which leave alone a click that has been answered.
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
