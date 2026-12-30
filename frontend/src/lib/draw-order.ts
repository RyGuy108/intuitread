// Pages are drawn one worker message at a time, so drawing the next pages together with the one
// being read makes the reader wait for all of them. The pages in view go first.

let drawing = 0;
let waiting: Array<() => void> = [];
const opened: Array<() => void> = [];

/** Say that a page in view is being drawn. Call what it returns once it is done or given up. */
export function drawFirst(): () => void {
  drawing += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    drawing -= 1;
    if (drawing) return;
    opened.splice(0).forEach((go) => go());
    const next = waiting;
    waiting = [];
    next.forEach((go) => go());
  };
}

/** Resolves when no page in view is being drawn. */
export function afterPagesInView(): Promise<void> {
  // A moment first, as the pages in view may only be about to start.
  return new Promise<void>((go) => setTimeout(go, 0)).then(() => (drawing ? new Promise<void>((go) => waiting.push(go)) : undefined));
}

const NO_PAGES_MS = 3000;

/** Resolves once the page a paper was just opened at is drawn, or can't be. */
export function afterFirstPage(): Promise<void> {
  return new Promise((go) => {
    opened.push(go);
    setTimeout(go, NO_PAGES_MS);
  });
}

// Leaving a paper while its pages are being drawn: the next page has to wait for each piece of the
// drawing, which nobody will see any more.
const LEAVING_MS = 1000;
let leavingUntil = 0;

/** The reader is about to leave the paper. Drawing goes on by itself if they stay after all. */
export function pauseDrawing(): void {
  leavingUntil = performance.now() + LEAVING_MS;
}

/** For a page's drawing, before each next piece of it. */
export function drawOn(next: () => void): void {
  const wait = leavingUntil - performance.now();
  if (wait > 0) setTimeout(next, wait);
  else next();
}
