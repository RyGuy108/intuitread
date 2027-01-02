// How wide the folders and the panel beside a notebook were dragged. Each is kept in this browser
// and stands as a CSS variable on <html>, which a script sets before the first paint (lib/theme.ts).
// Without one, the stylesheet has the width. It also keeps both from taking too much of the window.

export const SIDES = {
  folders: { key: "intuitread.sidebar.width", variable: "--sidebar-set", least: 180, most: 480 },
  notebook: { key: "intuitread.notebook.side.width", variable: "--nb-side-set", least: 260, most: 760 },
} as const;
export type Side = keyof typeof SIDES;

export const clampSide = (side: Side, width: number): number => Math.round(Math.min(SIDES[side].most, Math.max(SIDES[side].least, width)));

/** Null puts it back to the width it had at first. */
export function setSideWidth(side: Side, width: number | null): void {
  const { key, variable } = SIDES[side];
  const { style } = document.documentElement;
  if (width === null) style.removeProperty(variable);
  else style.setProperty(variable, `${clampSide(side, width)}px`);
  try {
    if (width === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(clampSide(side, width)));
  } catch {
    // storage is blocked: it is as at first next time
  }
}
