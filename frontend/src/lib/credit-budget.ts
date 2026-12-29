/** A monthly budget someone sets for themselves on their own computer, where nothing limits them. It
 * is kept in this browser and stops nothing. */
const KEY = "intuitread.credit-budget";

export function readBudget(): number | null {
  try {
    return parseBudget(window.localStorage.getItem(KEY) ?? "");
  } catch {
    return null;
  }
}

export function saveBudget(budget: number | null): void {
  try {
    if (budget === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, String(budget));
  } catch {
    // Without storage it lasts as long as the page.
  }
}

/** A whole number of credits, or null. */
export function parseBudget(text: string): number | null {
  const found = /^\s*(\d{1,3}(?:,\d{3})+|\d{1,6})\s*$/.exec(text);
  const budget = found ? Number(found[1].replaceAll(",", "")) : 0;
  return budget > 0 && budget <= 999_999 ? budget : null;
}
