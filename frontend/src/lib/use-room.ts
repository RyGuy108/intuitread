import { useCallback, useState } from "react";

/**
 * The widths up to which a paper is laid out differently, widest first. The stylesheets have a class
 * for each, `upTo960` and so on, and not the width of the window: a paper can have a part of it.
 */
const STEPS = [1500, 1180, 960, 900, 760, 480] as const;

/** How many of the steps a width is at or under. */
const stepsAt = (width: number) => STEPS.filter((step) => width <= step).length;

export interface Room {
  /** Goes on the element that the paper is laid out in. */
  measure: (element: HTMLElement | null) => (() => void) | undefined;
  className: string;
  /** Whether the side panel lies over the paper. */
  narrow: boolean;
  /** Whether a page at its usual size is wider than this. */
  small: boolean;
}

/** The room a paper has. It is taken to be `guess` until the paper is on screen. */
export function useRoom(guess: () => number): Room {
  const [steps, setSteps] = useState(() => stepsAt(guess()));
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const read = () => element.offsetWidth && setSteps(stepsAt(element.offsetWidth)); // 0 while it is hidden
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const under = STEPS.slice(0, steps);
  return { measure, className: under.map((step) => `upTo${step}`).join(" "), narrow: under.includes(960), small: under.includes(760) };
}
