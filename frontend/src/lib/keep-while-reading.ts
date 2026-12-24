const EVERY = 60_000;
/** A tab left open with nobody at it stops counting as being read after this long. */
const IDLE = 10 * 60_000;
const SIGNS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

/** Calls `ping` every minute while the tab is in view and someone is using it. Returns the stop. */
export function keepWhileReading(ping: () => void): () => void {
  let last = Date.now();
  const seen = () => {
    last = Date.now();
  };
  for (const sign of SIGNS) window.addEventListener(sign, seen, { passive: true });
  const timer = setInterval(() => {
    if (document.visibilityState === "visible" && Date.now() - last < IDLE) ping();
  }, EVERY);
  return () => {
    clearInterval(timer);
    for (const sign of SIGNS) window.removeEventListener(sign, seen);
  };
}
