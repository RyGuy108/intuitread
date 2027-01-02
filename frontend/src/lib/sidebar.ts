// The folders at the left: open or closed, for the library and for papers and notebooks alike. The
// choice is kept in this browser and stands as `data-sidebar` on <html>, which the stylesheet goes
// by, and which a script sets before the first paint (lib/theme.ts), so that nothing jumps.
//
// Beside a paper or notebook in a narrow window there is no room for it: there it lies "over" the
// page, for as long as it takes to open something else.

export const SIDEBAR_KEY = "intuitread.sidebar";
/** As in the stylesheet. */
const NARROW = 960;

const root = () => document.documentElement;
const overPage = () => window.innerWidth <= NARROW && !!document.querySelector(".screen");

function closedBefore(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "closed";
  } catch {
    return false; // storage is blocked
  }
}

const put = (state: "closed" | "over" | null) => (state ? root().setAttribute("data-sidebar", state) : root().removeAttribute("data-sidebar"));

/** Opens or closes it, and takes the keyboard to the button that undoes that. */
export function showSidebar(open: boolean): void {
  if (overPage()) put(open ? "over" : closedBefore() ? "closed" : null);
  else {
    put(open ? null : "closed");
    try {
      if (open) window.localStorage.removeItem(SIDEBAR_KEY);
      else window.localStorage.setItem(SIDEBAR_KEY, "closed");
    } catch {
      // storage is blocked: not remembered
    }
  }
  document.querySelector<HTMLElement>(open ? ".sidebarHide" : ".sidebarShow")?.focus({ preventScroll: true });
}

/** Where it lies over the page, it goes once something was chosen in it. */
export function leaveSidebar(): void {
  if (root().getAttribute("data-sidebar") === "over") put(closedBefore() ? "closed" : null);
}

/** Opens it for the tour, which points at what is in it. It is as it was when the page is next opened. */
export const revealSidebar = (): void => put(null);

/** How much of the window it takes from a paper. */
export function sidebarWidth(): number {
  if (typeof window === "undefined" || overPage()) return 0;
  return document.querySelector<HTMLElement>(".screen > .libSidebar")?.offsetWidth ?? 0;
}
