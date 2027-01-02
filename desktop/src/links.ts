// Links to the app's pages from outside it: in exported notes or from Claude. They lead to
// a page of the website, which hands them to the app if it is there. What is after the "#" stays in
// the browser, so the website never learns what is being opened. They give nobody else anything: they only name something in this library.

/** Also in backend/app/desktop.py. */
export const LINKS_URL = "https://intuitread.com/open#";
/** How that page, or a system that knows the app, hands over a link. */
const APP = "intuitread://open";

/** Pages that links may lead to. */
const PAGE = /^\/((?:papers|notebooks)\/[0-9a-f]{32})?(\?[^#]*)?$/;
export const isPage = (path: string) => PAGE.test(path);

/** The page that a link leads to, or null if it is not one of the app's. */
export function pageOf(link: string): string | null {
  const start = [LINKS_URL, APP].find((each) => link.startsWith(each));
  const path = start && link.slice(start.length);
  return path && isPage(path) ? path : null;
}
